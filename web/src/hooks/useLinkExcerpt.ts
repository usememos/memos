import { useMutation, useQuery } from "@tanstack/react-query";
import { getRequestToken } from "@/connect";
import { reachabilityFetch } from "@/lib/offline/reachability";
import { useReachability } from "./useReachability";

async function request(memo: string, url: string, confirmed: boolean, signal: AbortSignal) {
  const token = await getRequestToken();
  if (!token) throw new Error("Authentication required");
  const response = await reachabilityFetch("/api/link-excerpt", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ memo, url, confirmed }),
    redirect: "error",
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error("Excerpt unavailable");
  return response.json();
}

export function useLinkExcerpt(memo: string, url: string) {
  const online = useReachability() === "online";
  // Only the local eligibility check may run automatically.
  const eligibility = useQuery({
    queryKey: ["link-excerpt-available", memo, url],
    enabled: online,
    queryFn: async ({ signal }) => (await request(memo, url, false, signal)).available === true,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const lookup = useMutation({
    mutationFn: async (signal: AbortSignal) => {
      const { excerpt } = await request(memo, url, true, signal);
      if (typeof excerpt !== "string" || !excerpt.trim() || Array.from(excerpt).length > 300) throw new Error("No excerpt");
      return excerpt;
    },
    retry: false,
    networkMode: "always",
    gcTime: 0,
  });
  return { available: online && eligibility.data === true, lookup };
}
