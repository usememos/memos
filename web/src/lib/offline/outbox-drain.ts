import { create, equals, fromBinary } from "@bufbuild/protobuf";
import { FieldMaskSchema } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { attachmentServiceClient, memoServiceClient } from "@/connect";
import { getErrorMessage, getRetryAfterSeconds, hasConnectCode } from "@/lib/error";
import {
  type Attachment,
  AttachmentSchema,
  type UploadAttachmentSpec,
  UploadAttachmentSpecSchema,
} from "@/types/proto/api/attachment_service_pb";
import { type CreateMemoRequest, CreateMemoRequestSchema, LocationSchema, type Memo, MemoSchema } from "@/types/proto/api/memo_service_pb";
import {
  attachmentNameOf,
  beginOutboxCreate,
  countOutboxAttempt,
  decodeOutboxRequest,
  getOutboxRecord,
  getOutboxUser,
  isOutboxAvailable,
  markDiscardChecked,
  markOutboxFile,
  memoNameOf,
  nextQueuedRecord,
  OTHER_USER_RETENTION_MS,
  type OutboxFile,
  type OutboxRecord,
  readOutboxFile,
  refreshOutbox,
  rejectOutboxRecord,
  releaseOutboxFiles,
  removeOutboxRecord,
  renewOutboxRecordId,
  sameRequest,
  subscribeOutboxElsewhere,
  syncOutboxRecord,
} from "./outbox";
import { getReachability, isTransportFailure, onReachable } from "./reachability";

/**
 * Sends what waits in the outbox, oldest first, one item at a time. "No answer" means try
 * again later; "refused" means stop and ask the user. A refused item steps aside so the
 * ones behind it still send.
 */

/** An unclear failure is retried this many times before the item is set aside. */
export const MAX_UNCLEAR_ATTEMPTS = 5;
const LOCK_NAME = "memos-outbox-drain";
const RETRY_BASE_DELAY_MS = 2_000;
const RETRY_MAX_DELAY_MS = 60_000;
/** How soon to look again when another tab holds the drain. */
const LOCK_RETRY_MS = 2_000;

/** What the server's reply to a create means for the item. */
export type FailureKind =
  /** No answer. Keep the item and wait for the server. */
  | "unreachable"
  /** The session ended. Keep the item and wait for a sign-in. */
  | "unauthenticated"
  /** Refused for good. Set the item aside with the reason. */
  | "rejected"
  /** Refused for now, with a stated delay. Keep the item and wait that long. */
  | "wait"
  /** Unclear. Retry with back-off a limited number of times. */
  | "unclear";

export interface FailureVerdict {
  kind: FailureKind;
  /** For `wait`: how long the server asked for. */
  delayMs?: number;
}

const REJECTED_CODES: Code[] = [
  Code.InvalidArgument,
  Code.PermissionDenied,
  Code.FailedPrecondition,
  Code.NotFound,
  Code.OutOfRange,
  Code.Unimplemented,
];

/**
 * Whether trying a set-aside memo again, unchanged, can succeed. It cannot after a refusal:
 * the server said no to this content. It can after failures that were never understood.
 */
export const canRetryUnchanged = (error: { code: Code } | undefined): boolean =>
  error !== undefined && error.code !== Code.ResourceExhausted && !REJECTED_CODES.includes(error.code);

/**
 * Why a memo could not sync, as a sentence. A server's own message starts lowercase and has
 * no full stop; it is shown to a person, so it is read as one. `fallback` is used when the
 * failure carried no message.
 */
export function syncFailureSentence(item: { record: { lastError?: { message: string } } }, fallback: string): string {
  const reason = item.record.lastError?.message?.trim() || fallback;
  return `${reason.charAt(0).toUpperCase()}${reason.slice(1)}${/[.!?。]$/.test(reason) ? "" : "."}`;
}

/** Reads a failed create. AlreadyExists is not here: it needs a look at the existing memo. */
export function classifyFailure(error: unknown): FailureVerdict {
  if (isTransportFailure(error)) return { kind: "unreachable" };
  if (!(error instanceof ConnectError)) return { kind: "unclear" };
  if (error.code === Code.Unauthenticated) return { kind: "unauthenticated" };
  if (error.code === Code.ResourceExhausted) {
    // A rate limit states when to come back. A usage limit does not, because waiting does not help.
    const seconds = getRetryAfterSeconds(error);
    return seconds === undefined ? { kind: "rejected" } : { kind: "wait", delayMs: seconds * 1000 };
  }
  if (REJECTED_CODES.includes(error.code)) return { kind: "rejected" };
  return { kind: "unclear" };
}

/** Called for each memo the server has confirmed, so caches can take it in. */
export type OutboxSink = (memo: Memo, request: CreateMemoRequest) => void | Promise<void>;

/** Uploads one stored file under its spec. Always from the first byte. */
export type OutboxUploader = (spec: UploadAttachmentSpec, file: Blob) => Promise<Attachment>;

/** What the drain needs from the app: where sent memos go, and how a file is uploaded. */
export interface OutboxHandlers {
  onSent: OutboxSink;
  upload: OutboxUploader;
}

const NO_UPLOADER: OutboxUploader = async () => {
  throw new Error("No uploader is registered for the outbox");
};

let sink: OutboxSink = () => undefined;
let uploader: OutboxUploader = NO_UPLOADER;
let draining = false;
let timer: ReturnType<typeof setTimeout> | undefined;
// Counts each start and each stop of the drain, so work that outlives one can tell.
let registration = 0;
// Drains in a row that ended in an error of the browser's storage, not of the server.
let drainFailures = 0;
const MAX_DRAIN_RETRIES = 5;
// Whether this page has ever read the outbox. Only then is a failed read worth another try.
let outboxWasRead = false;

const toOutboxError = (error: unknown) => ({
  code: error instanceof ConnectError ? error.code : Code.Unknown,
  message: getErrorMessage(error),
});

const backoffDelay = (attempts: number) => Math.min(RETRY_BASE_DELAY_MS * 2 ** (attempts - 1), RETRY_MAX_DELAY_MS);

interface StepResult {
  /** Stop draining for now. */
  stop: boolean;
  /** When stopped: come back after this long. Without it, a later trigger resumes the drain. */
  retryInMs?: number;
}

const CONTINUE: StepResult = { stop: false };
const STOP: StepResult = { stop: true };

/**
 * The step after a request that went unanswered. With the server unreachable, the drain
 * starts again when it answers. The server may also answer Unavailable itself, while it
 * shuts down; it then counts as reachable and nothing would start the drain, so it is tried
 * again shortly.
 */
const unanswered = (): StepResult => (getReachability() === "online" ? { stop: true, retryInMs: RETRY_BASE_DELAY_MS } : STOP);

async function confirmSent(record: OutboxRecord, memo: Memo, request: CreateMemoRequest): Promise<StepResult> {
  // The server has the files now: stop showing them from local bytes before any view draws
  // the created memo, or it would keep a local URL that is about to go away.
  releaseOutboxFiles(record.id);
  // Caches first, the record last: the card never disappears between the two. The caches
  // are the signed-in account's: a send that outlived its own account's session is
  // confirmed without them.
  if (record.user === getOutboxUser()) await sink(memo, request);
  // Only the revision the server confirmed is removed. A memo edited while the caches were
  // being brought up to date stays queued, and the next pass sends the edit as an update.
  await removeOutboxRecord(record.id, record.request);
  return CONTINUE;
}

/**
 * The server already has a memo under this ID. Almost always that is this very memo: an
 * earlier attempt succeeded and its reply was lost. Only when the memo belongs to someone
 * else did the ID collide, and the item needs a new one.
 */
async function resolveExisting(record: OutboxRecord, request: CreateMemoRequest): Promise<StepResult> {
  let existing: Memo | undefined;
  try {
    existing = await memoServiceClient.getMemo({ name: memoNameOf(record.id) });
  } catch (error) {
    if (isTransportFailure(error)) return unanswered();
    // Not readable by this user: it is someone else's memo.
    if (!hasConnectCode(error, Code.NotFound, Code.PermissionDenied)) {
      return { stop: true, retryInMs: RETRY_BASE_DELAY_MS };
    }
  }
  if (existing && existing.creator === record.user) {
    // Looked up once more before the server's copy is touched: a tab that has not yet heard
    // that another tab sent this memo must not write its older text over what came after.
    const current = await syncOutboxRecord(record.id);
    if (!current || !sameRequest(current.request, record.request)) return CONTINUE;
    const wanted = request.memo ?? create(MemoSchema);
    const differences = changedPaths(existing, wanted);
    if (!current.editedPaths && differences.length) {
      // A pre-upgrade record cannot tell us which side changed. Keep both versions.
      await rejectOutboxRecord(
        record.id,
        { code: Code.FailedPrecondition, message: "This memo also changed on the server. Review your local changes before syncing" },
        record.request,
      );
      return CONTINUE;
    }
    const paths = differences.filter(
      (path) => current.editedPaths?.includes(path) || (path === "visibility" && current.editedPaths?.includes("space")),
    );
    if (paths.length === 0) return settle(record, existing, request);
    // The server's copy is from an attempt made before the memo was edited here. Confirming
    // it as it is would drop that edit, so the memo is brought up to date first.
    let updated: Memo;
    try {
      updated = await memoServiceClient.updateMemo({
        memo: create(MemoSchema, {
          name: existing.name,
          content: wanted.content,
          createTime: wanted.createTime,
          visibility: wanted.visibility,
          space: wanted.space,
          location: wanted.location,
          attachments: wanted.attachments.map((attachment) => create(AttachmentSchema, { name: attachment.name })),
        }),
        updateMask: create(FieldMaskSchema, { paths }),
      });
    } catch (error) {
      return handleFailure(record, error);
    }
    return settle(record, updated, request);
  }
  await renewOutboxRecordId(record.id);
  return CONTINUE;
}

/** What a queued memo differs in from the copy the server holds, as update-mask paths. */
function changedPaths(existing: Memo, wanted: Memo): string[] {
  const paths = new Set<string>();
  if (existing.content !== wanted.content) paths.add("content");
  if (existing.visibility !== wanted.visibility) paths.add("visibility");
  // A move always states the audience it lands with.
  if ((existing.space || "") !== (wanted.space || "")) paths.add("space").add("visibility");
  const names = (memo: Memo) => memo.attachments.map((attachment) => attachment.name).join("\n");
  if (names(existing) !== names(wanted)) paths.add("attachments");
  const sameLocation =
    existing.location && wanted.location
      ? equals(LocationSchema, existing.location, wanted.location)
      : !existing.location && !wanted.location;
  if (!sameLocation) paths.add("location");
  // The server keeps the time a memo was written to the second.
  if (wanted.createTime && wanted.createTime.seconds !== existing.createTime?.seconds) paths.add("create_time");
  return [...paths];
}

/**
 * Whether the server already has this file from an earlier attempt whose reply was lost. It
 * must be this user's: the ID was made in this browser, so an attachment of theirs under it
 * is this file. The size is not compared, because the server strips a photo's metadata and
 * keeps the smaller result.
 */
async function alreadyUploaded(record: OutboxRecord, file: OutboxFile): Promise<boolean> {
  try {
    const existing = await attachmentServiceClient.getAttachment({ name: attachmentNameOf(file.id) });
    return existing.creator === record.user;
  } catch (error) {
    if (hasConnectCode(error, Code.NotFound, Code.PermissionDenied)) return false;
    throw error;
  }
}

/**
 * Uploads the record's files that the server does not have yet. Each file is marked as
 * started before its upload, so a later attempt knows to ask the server first.
 */
async function uploadFiles(recordId: string) {
  const started = registration;
  for (const { id } of getOutboxRecord(recordId)?.files ?? []) {
    const record = getOutboxRecord(recordId);
    const file = record?.files?.find((candidate) => candidate.id === id);
    if (!record || !file || file.state === "uploaded") continue;
    if (file.state === "started" && (await alreadyUploaded(record, file))) {
      await markOutboxFile(recordId, id, "uploaded");
      continue;
    }
    const bytes = await readOutboxFile(id);
    if (!bytes) throw new ConnectError("A file of this memo is no longer stored on this device", Code.FailedPrecondition);
    await markOutboxFile(recordId, id, "started");
    // The drain may have been stopped, or the account changed, while this loop was waiting.
    // The uploader sends with whoever is signed in now, so nothing more goes out from here;
    // the author's own drain uploads the file.
    if (started !== registration || record.user !== getOutboxUser()) return;
    try {
      await uploader(fromBinary(UploadAttachmentSpecSchema, file.spec), bytes);
    } catch (error) {
      // The server holds this ID already: this very file, if an earlier attempt got through.
      if (!hasConnectCode(error, Code.AlreadyExists)) throw error;
      if (!(await alreadyUploaded(record, file))) throw new ConnectError(error.rawMessage, Code.FailedPrecondition);
    }
    await markOutboxFile(recordId, id, "uploaded");
  }
}

/** The request as the server wants it: attachments by name only. */
function toServerRequest(request: CreateMemoRequest): CreateMemoRequest {
  if (!request.memo || request.memo.attachments.length === 0) return request;
  const attachments = request.memo.attachments.map((attachment) => create(AttachmentSchema, { name: attachment.name }));
  return create(CreateMemoRequestSchema, { ...request, memo: { ...request.memo, attachments } });
}

async function sendRecord(record: OutboxRecord): Promise<StepResult> {
  try {
    await uploadFiles(record.id);
  } catch (error) {
    return handleFailure(record, error);
  }
  // The memo can be edited or discarded while its files upload, here or in another tab, and
  // another tab may have sent it: what is sent is what the database holds now.
  const sent = await syncOutboxRecord(record.id);
  if (!sent || sent.state !== "queued") return CONTINUE;
  // The request goes out with whoever is signed in now. A memo whose author's session ended
  // while its files uploaded is left for that author.
  if (sent.user !== getOutboxUser()) return CONTINUE;
  // An edit may have added a file since the uploads began. The memo is not created before
  // every file it names is on the server; the next pass uploads what is left.
  if (sent.files?.some((file) => file.state !== "uploaded")) return CONTINUE;
  if (!(await beginOutboxCreate(sent)) || sent.user !== getOutboxUser()) return CONTINUE;
  const request = decodeOutboxRequest(sent);
  let memo: Memo;
  try {
    memo = await memoServiceClient.createMemo(toServerRequest(request));
  } catch (error) {
    if (hasConnectCode(error, Code.AlreadyExists)) return resolveExisting(sent, request);
    return handleFailure(sent, error);
  }
  return settle(sent, memo, request);
}

/**
 * The server has the memo as `sent` asked for it, newly created or brought up to date. The
 * record may have changed while that request was out, and the user's last word wins over
 * the request that happened to be in flight.
 */
async function settle(sent: OutboxRecord, memo: Memo, request: CreateMemoRequest): Promise<StepResult> {
  const now = await syncOutboxRecord(sent.id);
  if (!now) return CONTINUE;
  if (now.discardedAt) return undoDiscardedCreate(now, memo);
  // Edited meanwhile: the server holds the older text. The record stays in the queue, and
  // the next pass finds the memo on the server and brings it up to date.
  if (!sameRequest(now.request, sent.request)) return CONTINUE;
  return confirmSent(now, memo, request);
}

/** An explicit discard survives a lost create reply and a page reload. */
async function undoDiscardedCreate(record: OutboxRecord, created?: Memo): Promise<StepResult> {
  if (record.user !== getOutboxUser()) return STOP;
  let memo = created;
  try {
    memo ??= await memoServiceClient.getMemo({ name: memoNameOf(record.id) });
    if (record.user !== getOutboxUser()) return STOP;
    if (memo.creator === record.user) await memoServiceClient.deleteMemo({ name: memo.name });
  } catch (error) {
    const verdict = classifyFailure(error);
    if (verdict.kind === "wait" || verdict.kind === "unauthenticated" || verdict.kind === "unreachable")
      return handleFailure(record, error);
    if (verdict.kind === "unclear") return unanswered();
    if (hasConnectCode(error, Code.NotFound, Code.PermissionDenied) && !memo) {
      // Another tab's create can still be in flight. Leave its explicit discard for the late reply.
      if (Date.now() - (record.discardedAt ?? 0) < OTHER_USER_RETENTION_MS) {
        await markDiscardChecked(record.id);
        return CONTINUE;
      }
    } else if (memo && !hasConnectCode(error, Code.NotFound)) {
      // Keep the server's copy accessible if the compensating delete fails.
      if (record.user === getOutboxUser()) await sink(memo, create(CreateMemoRequestSchema, { memo }));
    } else if (!memo) {
      return unanswered();
    }
  }
  await removeOutboxRecord(record.id);
  return CONTINUE;
}

/** Applies what a failed upload or create means to the record. */
async function handleFailure(record: OutboxRecord, error: unknown): Promise<StepResult> {
  const verdict = classifyFailure(error);
  switch (verdict.kind) {
    case "unreachable":
      return unanswered();
    case "unauthenticated":
      return STOP;
    case "wait":
      if (verdict.delayMs !== undefined) rememberRetryAfter(record.user, verdict.delayMs);
      return { stop: true, retryInMs: verdict.delayMs };
    case "rejected":
      // The verdict is on the request that was sent. A memo edited since stays queued.
      await rejectOutboxRecord(record.id, toOutboxError(error), record.request);
      return CONTINUE;
    case "unclear": {
      const attempts = await countOutboxAttempt(record.id, toOutboxError(error), record.request);
      // Not counted: the memo was edited or discarded meanwhile, and is looked at afresh.
      if (attempts === 0) return CONTINUE;
      if (attempts >= MAX_UNCLEAR_ATTEMPTS) {
        await rejectOutboxRecord(record.id, toOutboxError(error), record.request);
        return CONTINUE;
      }
      return { stop: true, retryInMs: backoffDelay(attempts) };
    }
  }
}

// The server limits the account. A fresh tab or another enqueue must honor the same deadline.
const retryDeadlines = new Map<string, number>();
const retryKey = (user: string) => `memos-outbox-retry-after:${user}`;

function retryDeadline(user: string): number {
  const local = retryDeadlines.get(user) ?? 0;
  try {
    return Math.max(local, Number(localStorage.getItem(retryKey(user))) || 0);
  } catch {
    return local;
  }
}

function rememberRetryAfter(user: string, delay: number) {
  const deadline = Math.max(retryDeadline(user), Date.now() + delay);
  try {
    localStorage.setItem(retryKey(user), String(deadline));
  } catch {
    retryDeadlines.set(user, deadline);
  }
}

async function drainQueue() {
  for (;;) {
    if (getReachability() !== "online") return;
    const record = nextQueuedRecord();
    if (!record) return;
    const wait = retryDeadline(record.user) - Date.now();
    if (wait > 0) {
      requestOutboxDrain(Math.min(wait, 2_147_483_647));
      return;
    }
    const result = record.discardedAt ? await undoDiscardedCreate(record) : await sendRecord(record);
    if (result.stop) {
      if (result.retryInMs !== undefined) requestOutboxDrain(result.retryInMs);
      return;
    }
  }
}

/**
 * Sends what waits, as the database has it. Another tab may have sent or edited a record a
 * moment ago, and sending this tab's older copy of it would put the old text back.
 */
async function drainFromStorage() {
  if (isOutboxAvailable()) outboxWasRead = true;
  const read = await refreshOutbox();
  // The read failed. Finding "nothing to send" in an outbox that could not be read is not a
  // finished drain: it is reported, so the drain is tried again, and again if the next read
  // fails too. A browser that never had a database is not reported.
  if (!read && outboxWasRead) throw new Error("The outbox could not be read");
  if (read) outboxWasRead = true;
  await drainQueue();
}

/**
 * Drains the outbox now. One tab drains at a time; where the browser has no Web Locks every
 * tab may, which is harmless because a repeated create is answered with AlreadyExists.
 */
export async function drainOutbox(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (locks) {
      await locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
        if (lock) await drainFromStorage();
        // Another tab is sending. It may stop before it learns of what waits here, so this
        // tab looks again shortly for as long as it has something queued.
        else if (nextQueuedRecord()) requestOutboxDrain(LOCK_RETRY_MS);
      });
    } else {
      await drainFromStorage();
    }
  } finally {
    draining = false;
  }
}

/** Asks for a drain soon, or after a delay. A later request replaces an earlier one. */
export function requestOutboxDrain(delayMs = 0) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    const started = registration;
    drainOutbox().then(
      () => {
        drainFailures = 0;
      },
      () => {
        // The browser's storage failed in the middle of a drain. Whatever was written is in
        // the database, so a few later tries pick up from there; without one, what still
        // waits would sit until some unrelated event.
        if (started !== registration || drainFailures >= MAX_DRAIN_RETRIES) return;
        drainFailures++;
        requestOutboxDrain(backoffDelay(drainFailures));
      },
    );
  }, delayMs);
}

/**
 * Starts sending: now, whenever the server becomes reachable, and whenever the tab is shown
 * again (the tab that was draining may have been closed). Returns a cleanup.
 */
export function startOutboxDrain(handlers: OutboxHandlers): () => void {
  sink = handlers.onSent;
  uploader = handlers.upload;
  registration++;
  drainFailures = 0;
  const unsubscribe = onReachable(() => requestOutboxDrain());
  // A memo queued in another tab is sent from here when that tab does not send it itself.
  const stopElsewhere = subscribeOutboxElsewhere(() => {
    if (nextQueuedRecord()) requestOutboxDrain();
  });
  const handleVisibility = () => {
    if (document.visibilityState === "visible") requestOutboxDrain();
  };
  document.addEventListener("visibilitychange", handleVisibility);
  requestOutboxDrain();
  return () => {
    unsubscribe();
    stopElsewhere();
    document.removeEventListener("visibilitychange", handleVisibility);
    clearTimeout(timer);
    timer = undefined;
    registration++;
    sink = () => undefined;
    uploader = NO_UPLOADER;
  };
}
