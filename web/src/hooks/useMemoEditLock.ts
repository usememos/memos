import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { flushSync } from "react-dom";
import { getAccessToken } from "@/auth-state";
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
  validating?: boolean;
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
    const previousSessionKey = `memos.edit-lock.release:${userName}:${name}`;
    let closed = false;
    let suspended = false;
    let readyToAcquire = false;
    let attempt = 0;
    let activeLock: ActiveMemoEditLock | undefined;
    let expiresAt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const rememberRelease = () => {
      if (expiresAt === 0) return;
      try {
        sessionStorage.setItem(previousSessionKey, sessionId);
      } catch {
        // Release still works when tab storage is unavailable.
      }
    };
    const finishRelease = async (previousSessionId: string) => {
      await memoServiceClient.releaseMemoEditLock({ name, sessionId: previousSessionId }, options);
      if (sessionStorage.getItem(previousSessionKey) === previousSessionId) sessionStorage.removeItem(previousSessionKey);
    };
    const release = () => {
      rememberRelease();
      void finishRelease(sessionId).catch(() => {
        // The next editor can retry the release, or the lock will expire.
      });
    };
    const handlePageHide = (event: PageTransitionEvent) => {
      if (closed) return;
      clearTimeout(timer);
      if (event.persisted) {
        suspended = true;
        attempt++;
        if (activeLock) {
          // Commit the disabled state before the browser freezes the page.
          const validatingLock = { ...activeLock, validating: true };
          flushSync(() => setLock((current) => (current?.sessionId === sessionId ? validatingLock : current)));
        }
        return;
      }
      closed = true;
      rememberRelease();
      const token = getAccessToken();
      if (!token) return;
      // A regular RPC can be cancelled when the browser tears down the page.
      void fetch(`/api/${name}:releaseEditLock`, {
        method: "POST",
        keepalive: true,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      }).catch(() => {
        // If the page cannot reach the server, the lease still expires.
      });
    };

    const acquire = async (renew: boolean) => {
      if (closed || suspended) return;
      const currentAttempt = ++attempt;
      try {
        const startedAt = Date.now();
        const result = await memoServiceClient.acquireMemoEditLock({ ...request, renew }, options);
        if (closed) {
          release();
          return;
        }
        if (currentAttempt !== attempt) return;
        const lifetime = result.expiresInSeconds * 1000;
        expiresAt = startedAt + lifetime;
        if (!activeLock) {
          // The timeline can still display the previous editor's cached copy.
          const memo = await memoServiceClient.getMemo({ name }, options);
          if (closed || currentAttempt !== attempt) return;
          queryClient.setQueryData(memoKeys.detail(name), memo);
          activeLock = { name, userName, sessionId, memo };
        }
        timer = setTimeout(() => void acquire(true), Math.max(0, expiresAt - Date.now() - (2 * lifetime) / 3));
        setLock(activeLock);
      } catch (error) {
        if (closed) {
          // The server may have granted the lock after cleanup sent its release.
          release();
          return;
        }
        if (currentAttempt !== attempt) return;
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
    const handlePageShow = (event: PageTransitionEvent) => {
      if (closed || !event.persisted || !suspended) return;
      suspended = false;
      if (readyToAcquire) void acquire(expiresAt > 0);
    };
    const open = async () => {
      try {
        const previousSessionId = sessionStorage.getItem(previousSessionKey);
        if (previousSessionId) {
          // The next editor can open before the previous release reaches the server.
          await finishRelease(previousSessionId);
        }
      } catch {
        // Acquisition has its own error handling if the server is unreachable.
      }
      readyToAcquire = true;
      await acquire(false);
    };
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
    void open();

    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handlePageShow);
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
