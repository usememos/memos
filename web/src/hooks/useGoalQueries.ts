import { create } from "@bufbuild/protobuf";
import { FieldMaskSchema } from "@bufbuild/protobuf/wkt";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { goalServiceClient } from "@/connect";
import { State } from "@/types/proto/api/common_pb";

export const goalKeys = {
  all: ["goals"] as const,
  lists: () => [...goalKeys.all, "list"] as const,
  list: (state: State, date: string) => [...goalKeys.lists(), state, date] as const,
  completions: () => [...goalKeys.all, "completions"] as const,
  completionRange: (startDate: string, endDate: string) => [...goalKeys.completions(), startDate, endDate] as const,
};

export function useGoals(state: State, date: string) {
  return useQuery({
    queryKey: goalKeys.list(state, date),
    queryFn: async () => {
      const response = await goalServiceClient.listGoals({ state, date });
      return response.goals;
    },
  });
}

export function useGoalCompletions(startDate: string, endDate: string) {
  return useQuery({
    queryKey: goalKeys.completionRange(startDate, endDate),
    queryFn: async () => {
      const response = await goalServiceClient.listGoalCompletions({ startDate, endDate });
      return response.completions;
    },
  });
}

export function useCreateGoal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ title, sortOrder = 0 }: { title: string; sortOrder?: number }) => {
      return await goalServiceClient.createGoal({ goal: { title, sortOrder } });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: goalKeys.all });
    },
  });
}

export function useUpdateGoal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ name, title, state, sortOrder }: { name: string; title?: string; state?: State; sortOrder?: number }) => {
      const paths: string[] = [];
      if (title !== undefined) paths.push("title");
      if (state !== undefined) paths.push("state");
      if (sortOrder !== undefined) paths.push("sort_order");
      return await goalServiceClient.updateGoal({
        goal: {
          name,
          ...(title !== undefined ? { title } : {}),
          ...(state !== undefined ? { state } : {}),
          ...(sortOrder !== undefined ? { sortOrder } : {}),
        },
        updateMask: create(FieldMaskSchema, { paths }),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: goalKeys.all });
    },
  });
}

export function useDeleteGoal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) => {
      await goalServiceClient.deleteGoal({ name });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: goalKeys.all });
    },
  });
}

export function useSetGoalCompletion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ name, date, completed }: { name: string; date: string; completed: boolean }) => {
      return await goalServiceClient.setGoalCompletion({ name, date, completed });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: goalKeys.all });
    },
  });
}
