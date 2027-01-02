import { Code, ConnectError } from "@connectrpc/connect";
import { useEffect } from "react";
import useNavigateTo from "@/hooks/useNavigateTo";
import { getErrorMessage } from "@/lib/error";
import { gotNoAnswer } from "@/lib/offline/reachability";
import { showErrorToast } from "@/lib/toast";

interface UseMemoDetailErrorOptions {
  error: Error | null;
}

const useMemoDetailError = ({ error }: UseMemoDetailErrorOptions) => {
  const navigateTo = useNavigateTo();

  useEffect(() => {
    if (!error) {
      return;
    }

    if (error instanceof ConnectError) {
      if (error.code === Code.Unauthenticated || error.code === Code.PermissionDenied || error.code === Code.NotFound) {
        navigateTo("/404", { replace: true });
        return;
      }
    }

    // The page itself says the memo is not available offline; a toast would only repeat it.
    if (gotNoAnswer(error)) {
      return;
    }

    // The server's message without its status code, or a translated one where there is one.
    showErrorToast(getErrorMessage(error));
  }, [error, navigateTo]);
};

export default useMemoDetailError;
