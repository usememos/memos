import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { memoServiceClient } from "@/connect";
import useCurrentUser from "@/hooks/useCurrentUser";
import { memoKeys } from "@/hooks/useMemoQueries";
import { getErrorMessage } from "@/lib/error";
import { newResourceId } from "@/lib/offline/ids";
import { gotNoAnswer } from "@/lib/offline/reachability";
import { showErrorToast } from "@/lib/toast";
import type { Memo } from "@/types/proto/api/memo_service_pb";

const REQUEST_TIMEOUT = 10_000;
const RENEW_RETRY_DELAY = 3_000;

interface ActiveMemoEditLock {
  name: string;
  userName: string;
  sessionId: string;
  memo: Memo;
}

/** Holds a saved memo's edit lock for as long as its editor is open. */
export function useMemoEditLock(name: string | undefined, onClose?: () => void) {
  const userName = useCurrentUser()?.name;
  const queryClient = useQueryClient();
  const [lock, setLock] = useState<ActiveMemoEditLock>();
  const reportFailure = useEffectEvent((error: unknown) => {
    showErrorToast(getErrorMessage(error));
    onClose?.();
  });

  useEffect(() => {
    if (!name || !userName) return;
    const sessionId = newResourceId();
    const request = { name, sessionId };
    const options = { timeoutMs: REQUEST_TIMEOUT };
    let closed = false;
    let expiresAt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const release = () => {
      void memoServiceClient.releaseMemoEditLock(request, options).catch(() => {
        // A lost connection leaves the reservation to expire on the server.
      });
    };

    const acquire = async (renew: boolean) => {
      try {
        const startedAt = Date.now();
        const result = await memoServiceClient.acquireMemoEditLock({ ...request, renew }, options);
        if (closed) {
          release();
          return;
        }
        const lifetime = result.expiresInSeconds * 1000;
        expiresAt = startedAt + lifetime;
        timer = setTimeout(() => void acquire(true), Math.max(0, expiresAt - Date.now() - (2 * lifetime) / 3));
        if (!renew) {
          // The timeline can still display the previous editor's cached copy.
          const memo = await memoServiceClient.getMemo({ name }, options);
          if (closed) return;
          queryClient.setQueryData(memoKeys.detail(name), memo);
          setLock({ name, userName, sessionId, memo });
        }
      } catch (error) {
        if (closed) {
          // The server may have granted the lock after cleanup sent its release.
          release();
          return;
        }
        if (renew && gotNoAnswer(error) && Date.now() < expiresAt) {
          timer = setTimeout(() => void acquire(true), Math.min(RENEW_RETRY_DELAY, expiresAt - Date.now()));
          return;
        }
        closed = true;
        clearTimeout(timer);
        setLock(undefined);
        release();
        reportFailure(error);
      }
    };
    void acquire(false);

    return () => {
      clearTimeout(timer);
      setLock((current) => (current?.sessionId === sessionId ? undefined : current));
      if (!closed) {
        closed = true;
        release();
      }
    };
  }, [name, queryClient, userName]);

  return lock?.name === name && lock?.userName === userName ? lock : undefined;
}
