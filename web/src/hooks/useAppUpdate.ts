import { useSyncExternalStore } from "react";
import { isUpdateReady, subscribeUpdateReady } from "@/lib/offline/register-sw";

/** Whether a new version of the app has been downloaded and waits for a reload. */
export const useUpdateReady = (): boolean => useSyncExternalStore(subscribeUpdateReady, isUpdateReady, () => false);
