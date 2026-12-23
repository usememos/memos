import { create } from "@bufbuild/protobuf";
import { FieldMaskSchema } from "@bufbuild/protobuf/wkt";
import { type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { userServiceClient } from "@/connect";
import useCurrentUser from "@/hooks/useCurrentUser";
import { buildUserSettingName, userNamePrefix } from "@/lib/resource-names";
import { mergeTagCounts } from "@/lib/tag";
import {
  type ListUserStatsRequest,
  ListUserStatsRequestSchema,
  User,
  UserNotification,
  UserNotification_Status,
  UserSetting,
  UserSetting_EditorSetting,
  UserSetting_GeneralSetting,
  UserSetting_Key,
  UserSettingSchema,
  UserStats,
} from "@/types/proto/api/user_service_pb";

const BATCH_GET_USERS_LIMIT = 100;
const USER_PROFILE_STALE_TIME = 1000 * 60 * 5;
type ListUserStatsQuery = Pick<ListUserStatsRequest, "state" | "filter">;
// ListUserStats aggregates across every user through the "users/-" wildcard parent.
const ALL_USERS_PARENT = `${userNamePrefix}-`;

// Query keys factory
export const userKeys = {
  all: ["users"] as const,
  details: () => [...userKeys.all, "detail"] as const,
  detail: (name: string) => [...userKeys.details(), name] as const,
  stats: () => [...userKeys.all, "stats"] as const,
  userStats: (name: string, filter?: string) =>
    filter ? ([...userKeys.stats(), name, filter] as const) : ([...userKeys.stats(), name] as const),
  allUserStats: (request: Partial<ListUserStatsQuery>) => [...userKeys.stats(), "all", request] as const,
  // Usage sits under stats so that every change that refreshes stats (memo
  // saves, deletes, attachment changes) refreshes usage too.
  usage: (name: string) => [...userKeys.stats(), "usage", name] as const,
  currentUser: () => [...userKeys.all, "current"] as const,
  memoViews: (parent?: string) => [...userKeys.all, "memoViews", parent] as const,
  notifications: () => [...userKeys.all, "notifications"] as const,
  byNames: (names: string[]) => [...userKeys.all, "byNames", ...[...names].sort()] as const,
  byUsernames: (usernames: string[]) => [...userKeys.all, "byUsernames", ...[...usernames].sort()] as const,
};

export const userDetailQueryOptions = (name: string) =>
  queryOptions({
    queryKey: userKeys.detail(name),
    queryFn: () => userServiceClient.getUser({ name }),
    staleTime: USER_PROFILE_STALE_TIME,
  });

export function useUser(name: string, options?: { enabled?: boolean }) {
  return useQuery({
    ...userDetailQueryOptions(name),
    enabled: options?.enabled ?? true,
  });
}

export function useUserStats(username?: string, options?: { enabled?: boolean; filter?: string }) {
  return useQuery({
    queryKey: username ? userKeys.userStats(username, options?.filter) : userKeys.stats(),
    queryFn: async () => {
      if (!username) {
        throw new Error("Username is required");
      }
      const stats = await userServiceClient.getUserStats({ name: username, filter: options?.filter });
      return stats;
    },
    enabled: !!username && (options?.enabled ?? true),
  });
}

/** The usage query of one user, for code that reads the limits outside React. It shares `useUserUsage`'s cache key. */
export const userUsageQueryOptions = (username: string) =>
  queryOptions({
    queryKey: userKeys.usage(username),
    queryFn: () => userServiceClient.getUserUsage({ name: `${username}/usage` }),
  });

/** A user's memo count and stored bytes, and the usage limits in effect for the user. */
export function useUserUsage(username?: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: username ? userKeys.usage(username) : userKeys.stats(),
    queryFn: async () => {
      if (!username) {
        throw new Error("Username is required");
      }
      return userServiceClient.getUserUsage({ name: `${username}/usage` });
    },
    enabled: !!username && (options?.enabled ?? true),
  });
}

export function useAllUserStats(request: Partial<ListUserStatsQuery> = {}, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: userKeys.allUserStats(request),
    queryFn: async () => {
      const { userStats } = await userServiceClient.listUserStats(
        create(ListUserStatsRequestSchema, { ...request, parent: ALL_USERS_PARENT }),
      );
      return userStats;
    },
    enabled: options?.enabled ?? true,
  });
}

export function useMemoViews(parent?: string) {
  return useQuery({
    queryKey: userKeys.memoViews(parent),
    queryFn: async () => {
      if (!parent) return [];
      const { memoViews } = await userServiceClient.listMemoViews({ parent });
      return memoViews;
    },
    enabled: !!parent,
  });
}

export function useNotifications() {
  const currentUser = useCurrentUser();

  return useQuery({
    queryKey: userKeys.notifications(),
    queryFn: async () => {
      if (!currentUser?.name) {
        return [];
      }
      const { notifications } = await userServiceClient.listUserNotifications({ parent: currentUser.name });
      return notifications;
    },
    enabled: !!currentUser?.name,
    staleTime: 1000 * 30, // 30 seconds - notifications should update frequently
  });
}

const updateCachedNotifications = (queryClient: QueryClient, update: (notifications: UserNotification[]) => UserNotification[]) => {
  const notifications = queryClient.getQueryData<UserNotification[]>(userKeys.notifications());
  if (notifications !== undefined) {
    queryClient.setQueryData<UserNotification[]>(userKeys.notifications(), update(notifications));
  }
};

const archiveNotification = (name: string) =>
  userServiceClient.updateUserNotification({
    notification: { name, status: UserNotification_Status.ARCHIVED },
    updateMask: create(FieldMaskSchema, { paths: ["status"] }),
  });

export function useArchiveNotification() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: archiveNotification,
    onSuccess: (updated) => {
      updateCachedNotifications(queryClient, (notifications) =>
        notifications.map((notification) => (notification.name === updated.name ? updated : notification)),
      );
      void queryClient.invalidateQueries({ queryKey: userKeys.notifications() });
    },
  });
}

/**
 * Marks every given notification as read. It waits for all of the requests before failing, so
 * the list is read again only once every write has landed and a partial failure shows what changed.
 */
export function useArchiveNotifications() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (names: string[]) => {
      const results = await Promise.allSettled(names.map(archiveNotification));
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: userKeys.notifications() }),
  });
}

export function useDeleteNotification() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (name: string) => {
      await userServiceClient.deleteUserNotification({ name });
      return name;
    },
    onSuccess: (name) => {
      updateCachedNotifications(queryClient, (notifications) => notifications.filter((notification) => notification.name !== name));
      void queryClient.invalidateQueries({ queryKey: userKeys.notifications() });
    },
  });
}

/**
 * Tag counts over the memos `filter` selects. A caller whose counts sit beside a memo list
 * passes the list's comment scope, so a tag never counts comments the list leaves out.
 */
export function useTagCounts(forCurrentUser = false, options?: { filter?: string }) {
  const currentUser = useCurrentUser();
  const filter = options?.filter;

  return useQuery<UserStats | Record<string, number>, Error, Record<string, number>>({
    queryKey:
      forCurrentUser && currentUser?.name
        ? userKeys.userStats(currentUser.name, filter)
        : [...userKeys.stats(), "tagCounts", forCurrentUser ? "current" : "all", filter ?? ""],
    queryFn: async (): Promise<UserStats | Record<string, number>> => {
      if (forCurrentUser) {
        if (!currentUser?.name) {
          return {};
        }
        return userServiceClient.getUserStats({ name: currentUser.name, filter });
      } else {
        // Fetch all user stats
        const { userStats } = await userServiceClient.listUserStats({ parent: ALL_USERS_PARENT, filter });

        // Aggregate tag counts from all users
        return mergeTagCounts(...userStats.map((stats) => stats.tagCounts));
      }
    },
    select: (data) => {
      if (forCurrentUser) {
        return mergeTagCounts((data as UserStats).tagCounts);
      }
      return data as Record<string, number>;
    },
    enabled: !forCurrentUser || !!currentUser?.name,
    staleTime: 1000 * 60 * 2, // 2 minutes - tags don't change frequently
  });
}

export function useUpdateUser() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ user, updateMask }: { user: Partial<User>; updateMask: string[] }) => {
      const updatedUser = await userServiceClient.updateUser({
        user: user as User,
        updateMask: create(FieldMaskSchema, { paths: updateMask }),
      });
      return updatedUser;
    },
    onSuccess: (updatedUser) => {
      queryClient.setQueryData(userKeys.detail(updatedUser.name), updatedUser);
      queryClient.invalidateQueries({ queryKey: userKeys.currentUser() });
    },
  });
}

export function useDeleteUser() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (name: string) => {
      await userServiceClient.deleteUser({ name });
      return name;
    },
    onSuccess: (name) => {
      queryClient.removeQueries({ queryKey: userKeys.detail(name) });
      queryClient.invalidateQueries({ queryKey: userKeys.all });
    },
  });
}

// Hook to fetch user settings
export function useUserSettings(parent?: string) {
  return useQuery({
    queryKey: [...userKeys.all, "settings", parent],
    queryFn: async () => {
      if (!parent) return { settings: [] };
      const { userSettings: settings } = await userServiceClient.listUserSettings({ parent });
      return { settings };
    },
    enabled: !!parent,
  });
}

// Hook to update user setting
export function useUpdateUserSetting() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ setting, updateMask }: { setting: UserSetting; updateMask: string[] }) => {
      const updatedSetting = await userServiceClient.updateUserSetting({
        userSetting: setting,
        updateMask: create(FieldMaskSchema, { paths: updateMask }),
      });
      return updatedSetting;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...userKeys.all, "settings"] });
    },
  });
}

// Hook to list all users, paging through every result.
export function useListUsers() {
  return useQuery({
    queryKey: userKeys.all,
    queryFn: async () => {
      const users: User[] = [];
      let pageToken = "";
      do {
        const response = await userServiceClient.listUsers({ pageToken });
        users.push(...response.users);
        pageToken = response.nextPageToken;
      } while (pageToken);
      return users;
    },
  });
}

// Hook to update user general setting (convenience wrapper)
export function useUpdateUserGeneralSetting(currentUserName?: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ generalSetting, updateMask }: { generalSetting: Partial<UserSetting_GeneralSetting>; updateMask: string[] }) => {
      if (!currentUserName) {
        throw new Error("No current user");
      }

      const settingName = buildUserSettingName(currentUserName, UserSetting_Key.GENERAL);
      const userSetting = create(UserSettingSchema, {
        name: settingName,
        value: {
          case: "generalSetting",
          value: generalSetting as UserSetting_GeneralSetting,
        },
      });

      const updatedSetting = await userServiceClient.updateUserSetting({
        userSetting,
        updateMask: create(FieldMaskSchema, { paths: updateMask }),
      });
      return updatedSetting;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...userKeys.all, "settings"] });
    },
  });
}

// Hook to update the user's EDITOR setting
export function useUpdateUserEditorSetting(currentUserName?: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (editorSetting: UserSetting_EditorSetting) => {
      if (!currentUserName) {
        throw new Error("No current user");
      }

      const userSetting = create(UserSettingSchema, {
        name: buildUserSettingName(currentUserName, UserSetting_Key.EDITOR),
        value: { case: "editorSetting", value: editorSetting },
      });
      return await userServiceClient.updateUserSetting({
        userSetting,
        updateMask: create(FieldMaskSchema, { paths: ["source_mode"] }),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...userKeys.all, "settings"] });
    },
  });
}

// Hook to fetch multiple users by names (returns Map<name, User>)
export function useUsersByNames(names: string[], options?: { enabled?: boolean }) {
  const queryClient = useQueryClient();
  const enabled = (options?.enabled ?? true) && names.length > 0;
  const uniqueNames = Array.from(new Set(names));

  return useQuery({
    queryKey: userKeys.byNames(uniqueNames),
    queryFn: async () => {
      const users = await Promise.all(
        uniqueNames.map(async (name) => {
          try {
            const user = await queryClient.fetchQuery(userDetailQueryOptions(name));
            return { name, user };
          } catch {
            return { name, user: undefined };
          }
        }),
      );

      const userMap = new Map<string, User | undefined>();
      for (const { name, user } of users) {
        userMap.set(name, user);
      }
      return userMap;
    },
    enabled,
    staleTime: USER_PROFILE_STALE_TIME,
  });
}

// Hook to fetch multiple users by usernames (returns Map<username, User>)
export function useUsersByUsernames(usernames: string[], options?: { enabled?: boolean }) {
  const queryClient = useQueryClient();
  const enabled = (options?.enabled ?? true) && usernames.length > 0;
  const uniqueUsernames = Array.from(new Set(usernames));

  return useQuery({
    queryKey: userKeys.byUsernames(uniqueUsernames),
    queryFn: async () => {
      const usersByUsername = new Map<string, User>();
      const missingUsernames: string[] = [];
      for (const username of uniqueUsernames) {
        const detailKey = userKeys.detail(`${userNamePrefix}${username}`);
        const cachedUser = queryClient.getQueryData<User>(detailKey);
        const cachedState = queryClient.getQueryState(detailKey);
        const cacheIsFresh = cachedState ? Date.now() - cachedState.dataUpdatedAt < USER_PROFILE_STALE_TIME : false;
        if (cachedUser && cacheIsFresh) {
          usersByUsername.set(username, cachedUser);
        } else {
          missingUsernames.push(username);
        }
      }

      const batches = [];
      for (let i = 0; i < missingUsernames.length; i += BATCH_GET_USERS_LIMIT) {
        batches.push(missingUsernames.slice(i, i + BATCH_GET_USERS_LIMIT));
      }

      const responses = await Promise.all(
        batches.map((batch) => userServiceClient.batchGetUsers({ names: batch.map((username) => `${userNamePrefix}${username}`) })),
      );
      const users = responses.flatMap((response) => response.users);
      for (const user of users) {
        usersByUsername.set(user.username, user);
        queryClient.setQueryData(userKeys.detail(user.name), user);
      }

      const userMap = new Map<string, User | undefined>();
      for (const username of uniqueUsernames) {
        userMap.set(username, usersByUsername.get(username));
      }
      return userMap;
    },
    enabled,
    staleTime: USER_PROFILE_STALE_TIME,
  });
}
