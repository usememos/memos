import "fake-indexeddb/auto";
import { create } from "@bufbuild/protobuf";
import { QueryClient } from "@tanstack/react-query";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clients = vi.hoisted(() => ({ getMemo: vi.fn(), createMemo: vi.fn() }));

vi.mock("@/connect", () => ({ memoServiceClient: clients }));

import { findMemoRecord, memoDetailQueryOptions } from "@/hooks/useMemoQueries";
import { closeOfflineDatabaseForTests } from "@/lib/offline/db";
import { enqueueMemo, loadOutbox, removeOutboxRecord, resetOutboxForTests, setOutboxUser } from "@/lib/offline/outbox";
import { CreateMemoRequestSchema, MemoSchema } from "@/types/proto/api/memo_service_pb";

describe("a memo still in the outbox", () => {
  let queryClient: QueryClient;

  beforeEach(async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    closeOfflineDatabaseForTests();
    resetOutboxForTests();
    await loadOutbox();
    setOutboxUser("users/alice");
    clients.getMemo.mockReset();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  const queue = () => enqueueMemo(create(CreateMemoRequestSchema, { memo: create(MemoSchema, { content: "not sent" }) }), "users/alice");

  it("is found by name with no query holding it, so its card shows while queries are paused", async () => {
    const pending = await queue();

    expect(findMemoRecord(queryClient, pending.name)?.content).toBe("not sent");
    expect(findMemoRecord(queryClient, "memos/unknown")).toBeUndefined();
  });

  it("is never asked of the server, which would answer NotFound and strip it from every view", async () => {
    const pending = await queue();

    const memo = await queryClient.fetchQuery({ ...memoDetailQueryOptions(pending.name), networkMode: "always" });

    expect(memo?.content).toBe("not sent");
    expect(clients.getMemo).not.toHaveBeenCalled();
  });

  it("is read from the server again once it has left the outbox", async () => {
    const pending = await queue();
    await removeOutboxRecord(pending.name.slice("memos/".length));
    clients.getMemo.mockResolvedValue(create(MemoSchema, { name: pending.name, content: "sent" }));

    expect(findMemoRecord(queryClient, pending.name)).toBeUndefined();
    const memo = await queryClient.fetchQuery({ ...memoDetailQueryOptions(pending.name), networkMode: "always" });

    expect(memo?.content).toBe("sent");
    expect(clients.getMemo).toHaveBeenCalledTimes(1);
  });
});
