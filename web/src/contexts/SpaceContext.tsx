import type { ConnectError } from "@connectrpc/connect";
import { createContext, type ReactNode, useCallback, useContext, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import useCurrentUser from "@/hooks/useCurrentUser";
import { useDevicePreferences } from "@/hooks/useDevicePreferences";
import { useSpace, useSpaces } from "@/hooks/useSpaceQueries";
import { buildCollectionScopeFilter, buildHiddenSpacesFilter, type CollectionScope, combineCELFilters } from "@/lib/cel-filter";
import { buildMemoCreatorFilter } from "@/lib/resource-names";
import { getDuplicateSpaceTitles } from "@/lib/space-display";
import { buildCollectionPath, getCollectionCreator, getCollectionHomePath, ROUTES, resolveCollectionRoute } from "@/router/routes";
import type { Space } from "@/types/proto/api/space_service_pb";

interface SpaceContextValue {
  spaces: Space[];
  spaceByName: ReadonlyMap<string, Space>;
  duplicateSpaceTitles: ReadonlySet<string>;
  selectedSpace?: Space;
  selectedSpaceName?: string;
  creatorUsername?: string;
  collectionScope: CollectionScope;
  memoFilter?: string;
  /** Spaces the viewer keeps off their own Home; empty everywhere else. `memoFilter` already leaves them out. */
  hiddenSpaceNames: readonly string[];
  /** The viewer is looking at their own memos outside any Space: Home, or its calendar, map and attachments. */
  isOwnHome: boolean;
  isLoadingSpaces: boolean;
  isSpacesError: boolean;
  isSpaceReady: boolean;
  spaceError: ConnectError | null;
  retrySpace: () => void;
  /** Opens the Space's timeline after creation or from an invitation. */
  selectSpace: (space: Space) => void;
}

const SpaceContext = createContext<SpaceContextValue | null>(null);
const NO_SPACES: Space[] = [];
const NO_SPACE_NAMES: readonly string[] = [];

export function SpaceProvider({ children }: { children: ReactNode }) {
  const user = useCurrentUser();
  const userName = user?.name;
  const location = useLocation();
  const navigate = useNavigate();
  const route = resolveCollectionRoute(location.pathname);
  const selectedSpaceName = route.spaceName;
  // Explore and a Space's timeline show every readable creator; only the personal Home defaults to the user.
  const creatorUsername = route.isCollection
    ? route.pathname === ROUTES.EXPLORE
      ? undefined
      : (getCollectionCreator(location.search) ?? (route.pathname === ROUTES.HOME ? user?.username : undefined))
    : undefined;
  const spacesQuery = useSpaces(userName);
  const spaceQuery = useSpace(userName, selectedSpaceName);
  const spaces = spacesQuery.data ?? NO_SPACES;
  const selectedSpace = spaceQuery.data;
  const spaceByName = useMemo(() => {
    const result = new Map(spaces.map((space) => [space.name, space]));
    if (selectedSpace) result.set(selectedSpace.name, selectedSpace);
    return result;
  }, [spaces, selectedSpace]);
  const { spacesHiddenFromHome } = useDevicePreferences();
  const isOwnHome = !selectedSpaceName && Boolean(user) && creatorUsername === user?.username;
  const joinedSpaces = spacesQuery.data;
  const hiddenSpaceNames = useMemo(() => {
    if (!isOwnHome || spacesHiddenFromHome.length === 0) return NO_SPACE_NAMES;
    // The server refuses a filter that names a Space the viewer has left, so those are dropped. Until the
    // Spaces have loaded every choice is kept, so hidden memos never show for a moment.
    if (!joinedSpaces) return spacesHiddenFromHome;
    const joined = new Set(joinedSpaces.map((space) => space.name));
    return spacesHiddenFromHome.filter((name) => joined.has(name));
  }, [isOwnHome, joinedSpaces, spacesHiddenFromHome]);
  const duplicateSpaceTitles = useMemo(() => getDuplicateSpaceTitles([...spaceByName.values()]), [spaceByName]);
  const collectionScope = useMemo<CollectionScope>(
    () => (selectedSpaceName ? { kind: "space", name: selectedSpaceName } : { kind: "all" }),
    [selectedSpaceName],
  );
  const selectSpace = useCallback(
    (space: Space) => {
      // A Space's timeline is never narrowed to one creator, so none is carried into it.
      navigate(buildCollectionPath(getCollectionHomePath(location), space.name));
    },
    [location, navigate],
  );
  const retrySpace = useCallback(() => {
    void spaceQuery.refetch();
  }, [spaceQuery.refetch]);
  const value = useMemo<SpaceContextValue>(
    () => ({
      spaces,
      spaceByName,
      duplicateSpaceTitles,
      selectedSpace,
      selectedSpaceName,
      creatorUsername,
      collectionScope,
      memoFilter: combineCELFilters(
        buildCollectionScopeFilter(collectionScope),
        creatorUsername && buildMemoCreatorFilter(creatorUsername),
        buildHiddenSpacesFilter(hiddenSpaceNames),
      ),
      hiddenSpaceNames,
      isOwnHome,
      isLoadingSpaces: spacesQuery.isPending,
      isSpacesError: spacesQuery.isError,
      isSpaceReady: !selectedSpaceName || (Boolean(userName) && spaceQuery.isSuccess),
      spaceError: spaceQuery.error,
      retrySpace,
      selectSpace,
    }),
    [
      spaces,
      spaceByName,
      duplicateSpaceTitles,
      selectedSpace,
      selectedSpaceName,
      creatorUsername,
      collectionScope,
      hiddenSpaceNames,
      isOwnHome,
      spacesQuery.isPending,
      spacesQuery.isError,
      userName,
      spaceQuery.isSuccess,
      spaceQuery.error,
      retrySpace,
      selectSpace,
    ],
  );

  return <SpaceContext.Provider value={value}>{children}</SpaceContext.Provider>;
}

export function useSpaceContext() {
  const context = useContext(SpaceContext);
  if (!context) throw new Error("useSpaceContext must be used within SpaceProvider");
  return context;
}

/** Look up a Space already available to the viewer, without requiring a provider. */
export function useSpaceByName(spaceName: string | undefined) {
  return useContext(SpaceContext)?.spaceByName.get(spaceName ?? "");
}

/**
 * The change a memo's menu offers for its Space: hide it while on the viewer's own Home, or show it again from
 * inside the hidden Space, where its memos are still found. Works without a provider.
 */
export function useSpaceHomeAction(spaceName: string | undefined): { space: Space; hide: boolean } | undefined {
  const context = useContext(SpaceContext);
  const { spacesHiddenFromHome } = useDevicePreferences();
  const space = context?.spaceByName.get(spaceName ?? "");
  if (!context || !space) return undefined;
  if (context.isOwnHome) return { space, hide: true };
  if (context.selectedSpaceName === space.name && spacesHiddenFromHome.includes(space.name)) return { space, hide: false };
  return undefined;
}

/** The viewer's role in the named Space, if their Space data includes it. */
export function useSpaceRole(spaceName: string | undefined) {
  return useSpaceByName(spaceName)?.currentUserRole;
}
