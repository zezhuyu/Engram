import { createHash } from 'node:crypto';
import { MDBError, type Document, type Scope } from '../core/types.js';
import type { Vault } from '../core/vault.js';

export const AGENT_PROJECTS_COLLECTION = 'agent-projects';
const PERSONAL_ID = 'personal';
const REGISTRY_SCOPE: Scope = { type: 'workspace', workspaceId: PERSONAL_ID, collectionId: AGENT_PROJECTS_COLLECTION };
const fail = (message: string): never => { throw new MDBError('INVALID_INPUT', message); };
const CACHE_TTL_MS = 5_000;
const projectCache = new Map<string, { project: AgentProject; expiresAt: number }>();
const registryCache = new Map<string, number>();
const cacheKey = (root: string, key: string) => `${root}\0${key}`;

export interface MoveProjectEventsOptions { apply?: boolean; limit?: number }
export interface MoveProjectEventsResult { planned: number; moved: number; skippedAlreadyMoved: number; skippedUnreadable: number; errors: Array<{ objectId: string; message: string }> }

/** Move project observations and sessions from Personal into its linked workspace. */
export async function moveProjectEvents(vault: Vault, key: string, options: MoveProjectEventsOptions = {}): Promise<MoveProjectEventsResult> {
  if (!vault.actor.permissions.includes('*')) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Owner access is required');
  if (typeof key !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,59}$/u.test(key)) fail('Invalid project key');
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1)) fail('limit must be a positive integer');

  const projectDoc = (await vault.listDocuments({ scopes: [REGISTRY_SCOPE] })).find(doc => doc.kind === 'agent_project' && doc.metadata.projectKey === key);
  if (!projectDoc) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Agent project not found or not accessible');
  const project = parse(projectDoc);
  if (project.state !== 'linked' || !project.workspaceId) throw new MDBError('INVALID_INPUT', 'Project must be linked before backfill');
  const destination = project.workspaceId;
  const scope: Scope = { type: 'workspace', workspaceId: destination };
  if (!(await vault.canAccess(scope, 'write'))) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Destination workspace is not writable');

  // Read current Personal objects through Vault so ACL filtering happens before metadata is inspected.
  const [currentDocs, destinationDocs, history] = await Promise.all([
    vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: PERSONAL_ID }] }),
    vault.listDocuments({ scopes: [scope] }),
    vault.listDocuments({ scopes: [{ type: 'workspace', workspaceId: PERSONAL_ID }], includeHistory: true })
  ]);
  const movedCopies = new Map(destinationDocs.map(doc => [movedFromKey(doc.metadata.movedFrom), doc]).filter((entry): entry is [string, Document] => !!entry[0]));
  const movedSources = new Set(movedCopies.keys());
  const active = currentDocs.filter(doc => doc.scope.type === 'workspace' && doc.scope.workspaceId === PERSONAL_ID && ['observation', 'session'].includes(doc.kind));
  const observations = active.filter(doc => doc.kind === 'observation' && matchesProject(doc, key));
  const sessionIds = new Set(observations.flatMap(doc => [doc.metadata.hostSessionId, doc.metadata.sessionId]).filter((id): id is string => typeof id === 'string'));
  const candidates = active.filter(doc => matchesProject(doc, key) || (doc.kind === 'session' && [doc.metadata.hostSessionId, doc.metadata.sessionId].some(id => typeof id === 'string' && sessionIds.has(id))));
  const byId = new Map<string, Document>();
  for (const doc of candidates) byId.set(doc.id, doc);
  const sources = [...byId.values()].sort((a, b) => Number(b.kind === 'session') - Number(a.kind === 'session') || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const limited = options.limit === undefined ? sources : sources.slice(0, options.limit);
  const result: MoveProjectEventsResult = { planned: limited.length, moved: 0, skippedAlreadyMoved: 0, skippedUnreadable: 0, errors: [] };

  for (const source of limited) {
    const movedKey = `${source.uri}\0${source.revisionId}`;
    if (movedSources.has(movedKey)) {
      // A crash after copy but before delete is completed safely on the next run.
      if (!options.apply) { result.skippedAlreadyMoved++; continue; }
      try {
        const existingCopy = movedCopies.get(movedKey);
        if (!existingCopy) throw new MDBError('INTERNAL', 'Verified destination copy disappeared');
        const readBack = await vault.get(existingCopy.id, existingCopy.revisionId);
        if (movedFromKey(readBack.metadata.movedFrom) !== movedKey || readBack.kind !== source.kind ||
          readBack.title !== source.title || readBack.body !== source.body || JSON.stringify(readBack.tags) !== JSON.stringify(source.tags)) {
          throw new MDBError('INTERNAL', 'Destination copy did not match source content and provenance');
        }
        await vault.delete(source.id, source.revisionId, deleteIdempotencyKey(source.id, source.revisionId)); result.moved++;
      }
      catch (error) { result.errors.push({ objectId: source.id, message: errorMessage(error) }); }
      continue;
    }
    if (!options.apply) continue;
    try {
      const original = await vault.get(source.id, source.revisionId);
      const metadata = {
        ...original.metadata,
        projectKey: key,
        movedFrom: { uri: original.uri, revisionId: original.revisionId },
        movedOriginalTimestamps: { createdAt: original.createdAt, updatedAt: original.updatedAt }
      };
      const copy = await vault.put({
        scope, kind: original.kind, title: original.title, body: original.body, tags: original.tags,
        links: [...original.links, { type: 'moved_from', target: original.uri, revisionId: original.revisionId }],
        evidence: [...original.evidence, { uri: original.uri, revisionId: original.revisionId }],
        status: original.status, metadata,
        idempotencyKey: copyIdempotencyKey(original.id, original.revisionId)
      });
      const readBack = await vault.get(copy.id, copy.revisionId);
      if (readBack.metadata.movedFrom && movedFromKey(readBack.metadata.movedFrom) === movedKey &&
        readBack.kind === original.kind && readBack.title === original.title && readBack.body === original.body &&
        JSON.stringify(readBack.tags) === JSON.stringify(original.tags)) {
        await vault.delete(original.id, original.revisionId, deleteIdempotencyKey(original.id, original.revisionId));
        movedSources.add(movedKey); result.moved++;
      } else throw new MDBError('INTERNAL', 'Moved copy did not preserve source provenance');
    } catch (error) {
      if (error instanceof MDBError && error.code === 'NOT_FOUND_OR_FORBIDDEN') result.skippedUnreadable++;
      else result.errors.push({ objectId: source.id, message: errorMessage(error) });
    }
  }
  // Deleted source objects with a corresponding destination copy are already complete.
  const latestHistory = new Map<string, Document>();
  for (const doc of history) latestHistory.set(doc.id, doc);
  const historical = new Map<string, Document[]>();
  for (const doc of history) historical.set(doc.id, [...(historical.get(doc.id) ?? []), doc]);
  const oldObservations = history.filter(doc => doc.kind === 'observation' && matchesProject(doc, key));
  const oldSessionIds = new Set(oldObservations.flatMap(doc => [doc.metadata.hostSessionId, doc.metadata.sessionId]).filter((id): id is string => typeof id === 'string'));
  result.skippedAlreadyMoved += [...latestHistory.values()].filter(doc => {
    if (doc.status !== 'deleted' || !['observation', 'session'].includes(doc.kind)) return false;
    const qualifies = matchesProject(doc, key) || (doc.kind === 'session' && [doc.metadata.hostSessionId, doc.metadata.sessionId].some(id => typeof id === 'string' && oldSessionIds.has(id)));
    return qualifies && (historical.get(doc.id) ?? []).some(revision => movedSources.has(`${revision.uri}\0${revision.revisionId}`));
  }).length;
  return result;
}

function matchesProject(doc: Document, key: string): boolean {
  if (doc.metadata.projectKey === key) return true;
  if (doc.metadata.projectKey !== undefined || typeof doc.metadata.project !== 'string') return false;
  try { return projectKeyOf(doc.metadata.project) === key; } catch { return false; }
}
function movedFromKey(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const moved = value as { uri?: unknown; revisionId?: unknown };
  return typeof moved.uri === 'string' && typeof moved.revisionId === 'string' ? `${moved.uri}\0${moved.revisionId}` : undefined;
}
function copyIdempotencyKey(id: string, revision: string): string { return `project-move:copy:${createHash('sha256').update(`${id}\0${revision}`).digest('hex')}`; }
function deleteIdempotencyKey(id: string, revision: string): string { return `project-move:delete:${createHash('sha256').update(`${id}\0${revision}`).digest('hex')}`; }
function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export type AgentProjectState = 'pending' | 'linked' | 'ignored';
export interface AgentProject {
  schemaVersion: 1;
  key: string;
  displayName: string;
  state: AgentProjectState;
  suggestedWorkspaceId: string;
  workspaceId?: string;
  aliases: string[];
  hosts: string[];
  counts: { observations: number };
  history: Array<{ state: AgentProjectState; workspaceId?: string; at: string; actorId: string }>;
  createdAt: string;
  updatedAt: string;
}
export type AgentProjectResolution = { state: AgentProjectState | 'unknown'; workspaceId?: string };

/** Stable, display-independent identity derived from the project folder name. */
export function projectKeyOf(name: string): string {
  if (typeof name !== 'string' || !name.trim() || name.length > 512 || /[\u0000-\u001f\u007f]/u.test(name)) fail('Invalid project name');
  const key = name.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/gu, '').replace(/[^a-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 60).replace(/-+$/gu, '');
  if (!key) fail('Project name does not contain a usable key');
  return key;
}

function parse(doc: Document): AgentProject {
  if (doc.kind !== 'agent_project' || doc.status !== 'active') throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Object not found or not accessible');
  try {
    const value = JSON.parse(doc.body) as AgentProject;
    if (value.schemaVersion !== 1 || typeof value.key !== 'string' || !['pending', 'linked', 'ignored'].includes(value.state)) throw new Error('invalid schema');
    return value;
  } catch { throw new MDBError('INTERNAL', 'Agent project registry record is malformed'); }
}
function safeLabel(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') fail(`Invalid ${label}`);
  const text = value as string;
  if (!text.trim() || text.length > max || text.trim() !== text || /[\u0000-\u001f\u007f]/u.test(text)) fail(`Invalid ${label}`);
  return text;
}
function addUnique(values: string[], value: string | undefined): string[] {
  if (!value) return values;
  safeLabel(value, 'alias', 512);
  return values.includes(value) ? values : [...values, value].slice(-100);
}

/** Versioned project decisions in Personal; the derived collection can be rebuilt from the journal. */
export class AgentProjectRegistry {
  constructor(private readonly vault: Vault, private readonly now: () => Date = () => new Date()) {}

  moveProjectEvents(key: string, options: MoveProjectEventsOptions = {}): Promise<MoveProjectEventsResult> {
    return moveProjectEvents(this.vault, key, options);
  }

  private cached(key: string): AgentProject | undefined {
    const id = cacheKey(this.vault.root, key), entry = projectCache.get(id);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now().getTime()) { projectCache.delete(id); return undefined; }
    return entry.project;
  }
  private cache(project: AgentProject): void {
    const expiresAt = this.now().getTime() + CACHE_TTL_MS;
    projectCache.set(cacheKey(this.vault.root, project.key), { project, expiresAt });
    registryCache.set(this.vault.root, expiresAt);
  }
  private invalidate(key: string): void { projectCache.delete(cacheKey(this.vault.root, key)); }

  /** Creates the registry collection using the owner Vault API. */
  async ensureRegistry(): Promise<void> {
    this.requireOwner();
    // Positive registry knowledge is cached for five seconds; external changes
    // converge after that bounded TTL without scanning all cached project keys.
    if ((registryCache.get(this.vault.root) ?? 0) > this.now().getTime()) return;
    let workspaces = await this.vault.listWorkspaces();
    if (!workspaces.some(workspace => workspace.id === PERSONAL_ID)) {
      await this.vault.createWorkspace(PERSONAL_ID, 'Personal workspace and owner-reviewed agent project registry');
      workspaces = await this.vault.listWorkspaces();
    }
    if (!(await this.vault.listCollections(PERSONAL_ID)).some(collection => collection.id === AGENT_PROJECTS_COLLECTION)) {
      await this.vault.createCollection(PERSONAL_ID, AGENT_PROJECTS_COLLECTION, 'Owner-reviewed coding agent project registry');
    }
    registryCache.set(this.vault.root, this.now().getTime() + CACHE_TTL_MS);
  }

  /** Record an observation as pending; it never creates a workspace or changes ACLs. */
  async observe(key: string, input: { displayName: string; host?: string; cwdHash?: string }): Promise<AgentProject> {
    const validKey = this.validateKey(key), displayName = safeLabel(input.displayName, 'displayName', 512);
    const host = input.host === undefined ? undefined : safeLabel(input.host, 'host', 128);
    const cwdHash = input.cwdHash === undefined ? undefined : safeLabel(input.cwdHash, 'cwdHash', 128);
    await this.requireRegistryAccess('write');
    const cached = this.cached(validKey);
    const doc = cached ? undefined : await this.find(validKey), now = this.now().toISOString();
    if (cached) {
      const aliases = addUnique(cached.aliases, cwdHash), hosts = addUnique(cached.hosts, host);
      if (aliases === cached.aliases && hosts === cached.hosts) return cached;
      const currentDoc = await this.find(validKey);
      if (!currentDoc) { this.invalidate(validKey); return this.observe(validKey, input); }
      const updated: AgentProject = { ...cached, aliases, hosts, counts: { observations: cached.counts.observations + 1 }, updatedAt: now };
      const saved = parse(await this.vault.patch({ objectId: currentDoc.id, expectedRevisionId: currentDoc.revisionId, body: JSON.stringify(updated), metadataPatch: { state: updated.state, displayName: updated.displayName, observations: updated.counts.observations } }));
      this.cache(saved); return saved;
    }
    if (doc) {
      const current = parse(doc), aliases = addUnique(current.aliases, cwdHash), hosts = addUnique(current.hosts, host);
      // observations counts distinct project sightings (creation or a newly seen alias/host), not hook events.
      if (aliases === current.aliases && hosts === current.hosts) { this.cache(current); return current; }
      const updated: AgentProject = { ...current, displayName: current.displayName || displayName, aliases, hosts, counts: { observations: current.counts.observations + 1 }, updatedAt: now };
      const saved = parse(await this.vault.patch({ objectId: doc.id, expectedRevisionId: doc.revisionId, body: JSON.stringify(updated), metadataPatch: { state: updated.state, displayName: updated.displayName, observations: updated.counts.observations } }));
      this.cache(saved); return saved;
    }
    const project: AgentProject = { schemaVersion: 1, key: validKey, displayName, state: 'pending', suggestedWorkspaceId: validKey, aliases: cwdHash ? [cwdHash] : [], hosts: host ? [host] : [], counts: { observations: 1 }, history: [{ state: 'pending', at: now, actorId: this.vault.actor.actorId }], createdAt: now, updatedAt: now };
    try {
      const saved = parse(await this.vault.put({ scope: REGISTRY_SCOPE, kind: 'agent_project', title: `Agent project: ${displayName}`, body: JSON.stringify(project), status: 'active', idempotencyKey: `agent-project:${validKey}:initial`, metadata: { registrySchema: 1, projectKey: validKey, state: project.state, displayName, observations: 1 } }));
      this.cache(saved); return saved;
    } catch (error) {
      if (!(error instanceof MDBError) || error.code !== 'CONFLICT') throw error;
      const raced = await this.find(validKey);
      if (raced) return this.observe(validKey, input);
      throw error;
    }
  }

  async resolve(key: string): Promise<AgentProjectResolution> {
    const validKey = this.validateKey(key); await this.requireRegistryAccess('read');
    const cached = this.cached(validKey);
    if (cached) return cached.state === 'linked' && cached.workspaceId ? { state: 'linked', workspaceId: cached.workspaceId } : { state: cached.state };
    const doc = await this.find(validKey); if (!doc) return { state: 'unknown' };
    const project = parse(doc);
    this.cache(project);
    if (project.state === 'linked' && project.workspaceId && await this.destinationExists(project.workspaceId, 'read')) return { state: 'linked', workspaceId: project.workspaceId };
    return { state: project.state === 'linked' ? 'pending' : project.state };
  }

  async link(key: string, workspaceId: string, options: { createWorkspace?: boolean; description?: string } = {}): Promise<AgentProject> {
    this.requireOwner();
    const id = this.validateKey(key), destinationId = safeLabel(workspaceId, 'workspaceId', 128);
    let workspaces = await this.vault.listWorkspaces();
    if (!workspaces.some(workspace => workspace.id === destinationId) && options.createWorkspace) {
      await this.vault.createWorkspace(destinationId, options.description ?? `Memory for ${id}`);
      workspaces = await this.vault.listWorkspaces();
    }
    if (!workspaces.some(workspace => workspace.id === destinationId && !workspace.retired) || !(await this.vault.canAccess({ type: 'workspace', workspaceId: destinationId }, 'read')) || !(await this.vault.canAccess({ type: 'workspace', workspaceId: destinationId }, 'write'))) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Destination workspace not found or not accessible');
    const current = await this.requiredProject(id);
    if (current.state === 'linked' && current.workspaceId === destinationId) return current;
    await this.grantCapturePrincipals(destinationId);
    return this.transition(current, 'linked', destinationId);
  }

  async remap(key: string, workspaceId: string): Promise<AgentProject> {
    this.requireOwner();
    const id = this.validateKey(key), destinationId = safeLabel(workspaceId, 'workspaceId', 128);
    if (!(await this.vault.listWorkspaces()).some(workspace => workspace.id === destinationId && !workspace.retired) || !(await this.vault.canAccess({ type: 'workspace', workspaceId: destinationId }, 'read')) || !(await this.vault.canAccess({ type: 'workspace', workspaceId: destinationId }, 'write'))) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Destination workspace not found or not accessible');
    const current = await this.requiredProject(id);
    if (current.state === 'linked' && current.workspaceId === destinationId) return current;
    await this.grantCapturePrincipals(destinationId);
    return this.transition(current, 'linked', destinationId);
  }

  async unlink(key: string): Promise<AgentProject> {
    this.requireOwner(); const current = await this.requiredProject(this.validateKey(key));
    return this.transition(current, 'pending');
  }
  async ignore(key: string): Promise<AgentProject> {
    this.requireOwner(); const current = await this.requiredProject(this.validateKey(key));
    return this.transition(current, 'ignored');
  }
  async list(): Promise<AgentProject[]> {
    if ((await this.vault.listWorkspaces()).some(workspace => workspace.id === PERSONAL_ID) &&
      (await this.vault.canAccess({ type: 'workspace', workspaceId: PERSONAL_ID }, 'read')) &&
      !(await this.vault.listCollections(PERSONAL_ID)).some(collection => collection.id === AGENT_PROJECTS_COLLECTION)) return [];
    await this.requireRegistryAccess('read');
    return (await this.vault.listDocuments({ scopes: [REGISTRY_SCOPE] })).filter(doc => doc.kind === 'agent_project').map(parse).sort((a, b) => a.key.localeCompare(b.key));
  }

  private validateKey(key: string): string {
    if (typeof key !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,59}$/u.test(key)) fail('Invalid project key');
    return key;
  }
  private async find(key: string): Promise<Document | undefined> {
    return (await this.vault.listDocuments({ scopes: [REGISTRY_SCOPE] })).find(doc => doc.kind === 'agent_project' && doc.metadata.projectKey === key);
  }
  private async requiredProject(key: string): Promise<AgentProject> {
    await this.requireRegistryAccess('write'); const doc = await this.find(key);
    if (!doc) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Agent project not found or not accessible');
    return parse(doc);
  }
  private async transition(current: AgentProject, state: AgentProjectState, workspaceId?: string): Promise<AgentProject> {
    const doc = await this.find(current.key); if (!doc) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Agent project not found or not accessible');
    const now = this.now().toISOString(), history = [...current.history, { state, ...(workspaceId ? { workspaceId } : {}), at: now, actorId: this.vault.actor.actorId }];
    const next: AgentProject = { ...current, state, ...(workspaceId ? { workspaceId } : {}), updatedAt: now, history };
    if (!workspaceId) delete next.workspaceId;
    const saved = parse(await this.vault.patch({ objectId: doc.id, expectedRevisionId: doc.revisionId, body: JSON.stringify(next), metadataPatch: { state, ...(workspaceId ? { workspaceId } : {}) } }));
    this.invalidate(current.key); this.cache(saved); return saved;
  }
  private async destinationExists(id: string, access: 'read' | 'write'): Promise<boolean> {
    return (await this.vault.listWorkspaces()).some(workspace => workspace.id === id && !workspace.retired) && await this.vault.canAccess({ type: 'workspace', workspaceId: id }, access);
  }
  private async grantCapturePrincipals(workspaceId: string): Promise<void> {
    const personal = (await this.vault.listWorkspaces()).find(workspace => workspace.id === PERSONAL_ID);
    if (!personal) return;
    const { listRegistrations } = await import('./capture.js');
    const principals = new Set((await listRegistrations(this.vault.root)).filter(reg => reg.host === 'claude-code' || reg.host === 'codex').map(reg => reg.principalId));
    for (const actorId of principals) {
      const permissions = personal.grants?.[actorId] ?? [];
      if (permissions.includes('read') && permissions.includes('write')) await this.vault.grant(workspaceId, actorId, ['read', 'write']);
    }
  }
  private async requireRegistryAccess(action: 'read' | 'write'): Promise<void> {
    const workspaces = await this.vault.listWorkspaces();
    if (!workspaces.some(workspace => workspace.id === PERSONAL_ID) || !(await this.vault.canAccess(REGISTRY_SCOPE, action))) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Agent project registry is not available');
  }
  private requireOwner(): void { if (!this.vault.actor.permissions.includes('*')) throw new MDBError('NOT_FOUND_OR_FORBIDDEN', 'Owner access is required'); }
}
