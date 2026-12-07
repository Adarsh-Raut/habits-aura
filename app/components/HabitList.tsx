"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IoPencil, IoTrashBin } from "react-icons/io5";
import { toast } from "sonner";
import HabitCard from "./HabitCard";
import EmptyState from "./EmptyState";
import type { Habit } from "@/app/types/habit";
import { preloadCompleteSound } from "@/lib/audio";
import { celebrateCompletion, completionOrigin } from "@/lib/completion-feedback";
import Portal from "./Portal";
import { useRouter } from "next/navigation";

type HabitListProps = {
  initialHabits: Habit[];
  todayWeekdayKey: string;
};

type ToggleInput = {
  habit: Habit;
  origin: ReturnType<typeof completionOrigin>;
};

type MenuState = {
  habitId: string;
  top: number;
  left: number;
} | null;

const HABITS_QUERY_KEY = ["habits"] as const;
const TOGGLE_MUTATION_KEY = ["toggleHabit"] as const;

const nextStatusMap: Record<"NONE" | "COMPLETED" | "SKIPPED", "NONE" | "COMPLETED" | "SKIPPED"> = {
  NONE: "COMPLETED",
  COMPLETED: "SKIPPED",
  SKIPPED: "NONE",
};

function getOptimisticStreak(
  currentStatus: "NONE" | "COMPLETED" | "SKIPPED",
  currentStreak: number,
  nextStatus: "NONE" | "COMPLETED" | "SKIPPED",
) {
  if (currentStatus === "NONE" && nextStatus === "COMPLETED") {
    return currentStreak + 1;
  }

  if (currentStatus === "COMPLETED" && nextStatus === "SKIPPED") {
    return 0;
  }

  if (currentStatus === "SKIPPED" && nextStatus === "NONE") {
    return 0;
  }

  return currentStreak;
}

async function fetchHabits(): Promise<Habit[]> {
  const res = await fetch("/api/habits", { cache: "no-store" });

  if (!res.ok) throw new Error("Failed to load habits");

  const data = (await res.json()) as {
    habits: (Omit<Habit, "createdAt"> & { createdAt: string })[];
  };

  return data.habits.map((habit) => ({
    ...habit,
    createdAt: new Date(habit.createdAt),
  }));
}

export default function HabitList({
  initialHabits,
  todayWeekdayKey,
}: HabitListProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [menuState, setMenuState] = useState<MenuState>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const { data: habits } = useQuery({
    queryKey: HABITS_QUERY_KEY,
    queryFn: fetchHabits,
    initialData: initialHabits,
  });

  useEffect(() => {
    preloadCompleteSound();
  }, []);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (!menuState) {
        return;
      }

      const target = event.target as Element | null;
      const clickedTrigger = target?.closest(
        `[data-habit-menu-trigger="${menuState.habitId}"]`,
      );

      if (clickedTrigger) {
        return;
      }

      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuState(null);
      }
    }

    if (menuState) {
      document.addEventListener("mousedown", handleClickOutside);
    }

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [menuState]);

  const toggleMutation = useMutation({
    mutationKey: TOGGLE_MUTATION_KEY,
    mutationFn: async ({ habit }: ToggleInput) => {
      const res = await fetch(`/api/habits/${habit.id}`, { method: "PATCH" });

      if (!res.ok) throw new Error("Failed to update");

      const data = (await res.json()) as { currentStreak: number; status: Habit["status"] };
      return data;
    },
    onMutate: async ({ habit, origin }) => {
      await queryClient.cancelQueries({ queryKey: HABITS_QUERY_KEY });

      const previousHabits = queryClient.getQueryData<Habit[]>(HABITS_QUERY_KEY);

      const previousStatus = habit.status;
      const newStatus = nextStatusMap[habit.status];
      // Celebrate on the tap, not after the server answers (which can take seconds).
      if (newStatus === "COMPLETED") celebrateCompletion(origin);
      const optimisticStreak = getOptimisticStreak(
        previousStatus,
        habit.streak,
        newStatus,
      );

      queryClient.setQueryData<Habit[]>(HABITS_QUERY_KEY, (current) =>
        (current ?? []).map((item) =>
          item.id === habit.id
            ? { ...item, status: newStatus, streak: optimisticStreak }
            : item,
        ),
      );

      return { previousHabits };
    },
    onSuccess: ({ status, currentStreak }, { habit }) => {
      // This mutation still counts as pending here. If another tap is in
      // flight, writing an older answer would make the box flip back.
      if (queryClient.isMutating({ mutationKey: TOGGLE_MUTATION_KEY }) > 1) return;
      queryClient.setQueryData<Habit[]>(HABITS_QUERY_KEY, (current) =>
        (current ?? []).map((item) =>
          item.id === habit.id ? { ...item, status, streak: currentStreak } : item,
        ),
      );
    },
    onError: (_error, _input, context) => {
      if (context?.previousHabits) {
        queryClient.setQueryData(HABITS_QUERY_KEY, context.previousHabits);
      }
      toast.error("Failed to update habit. Please try again.");
      // Resync with the server once the last pending tap has settled.
      if (queryClient.isMutating({ mutationKey: TOGGLE_MUTATION_KEY }) <= 1) {
        queryClient.invalidateQueries({ queryKey: HABITS_QUERY_KEY });
      }
    },
    onSettled: (_data, _error, { habit }) => {
      queryClient.invalidateQueries({ queryKey: ["habitStats", habit.id] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (habitId: string) => {
      const res = await fetch(`/api/habits/${habitId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete");
    },
    onMutate: async (habitId: string) => {
      await queryClient.cancelQueries({ queryKey: HABITS_QUERY_KEY });

      const previousHabits = queryClient.getQueryData<Habit[]>(HABITS_QUERY_KEY);

      queryClient.setQueryData<Habit[]>(HABITS_QUERY_KEY, (current) =>
        (current ?? []).filter((item) => item.id !== habitId),
      );

      return { previousHabits };
    },
    onError: (_error, _habitId, context) => {
      if (context?.previousHabits) {
        queryClient.setQueryData(HABITS_QUERY_KEY, context.previousHabits);
      }
      toast.error("Failed to delete habit. Please try again.");
    },
    onSuccess: () => {
      toast.success("Habit deleted");
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: HABITS_QUERY_KEY });
    },
  });

  const openMenu = useCallback(function openMenu(
  habit: Habit,
  trigger: HTMLButtonElement,
) {
  const rect = trigger.getBoundingClientRect();
  const menuWidth = 200;
  const menuHeight = 120;
  const padding = 8;

  let left = (rect.left + rect.right) / 2 - menuWidth / 2;

  if (left < padding) {
    left = padding;
  }

  if (left + menuWidth > window.innerWidth - padding) {
    left = window.innerWidth - menuWidth - padding;
  }

  let top = rect.bottom + padding;
  if (top + menuHeight > window.innerHeight) {
    top = rect.top - menuHeight - padding;
  }

  setMenuState({ habitId: habit.id, top, left });
}, []);

  const { mutate: toggle } = toggleMutation;
  const toggleHabit = useCallback((habit: Habit, button: HTMLButtonElement) => {
    toggle({ habit, origin: completionOrigin(button) });
  }, [toggle]);

  const { mutate: removeHabit } = deleteMutation;

  function deleteHabit(habit: Habit) {
    setMenuState(null);
    removeHabit(habit.id);
  }

  function openEditHabit(habit: Habit) {
    setMenuState(null);
    router.push(`/habit/${habit.id}/edit`);
  }

  const activeHabit =
    menuState ? habits.find((habit) => habit.id === menuState.habitId) ?? null : null;

  if (habits.length === 0) {
    return <EmptyState />;
  }

  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {habits.map((habit) => (
          <HabitCard
            key={habit.id}
            habit={habit}
            todayWeekdayKey={todayWeekdayKey}
            onToggleHabit={toggleHabit}
            onOpenMenu={openMenu}
          />
        ))}
      </div>
      <Portal>
        <div
          ref={menuRef}
          className={`fixed bg-white border border-ash rounded-xl p-1 sm:p-2 shadow-xl z-[100] w-auto min-w-[80px] sm:min-w-[140px] max-w-[200px] transition-opacity duration-150 ${
            menuState && activeHabit
              ? "opacity-100 visible"
              : "opacity-0 invisible pointer-events-none"
          }`}
          style={{
            top: menuState?.top ?? 0,
            left: menuState?.left ?? 0,
          }}
        >
          {activeHabit && (
            <>
              <button
                type="button"
                className="w-full flex items-center gap-3 px-3 py-2 text-ink hover:bg-base-200 rounded-lg transition-colors min-h-11 font-semibold"
                onClick={() => openEditHabit(activeHabit)}
              >
                <IoPencil className="w-5 h-5 shrink-0" />
                <span className="hidden sm:inline">Edit</span>
              </button>
              <button
                onClick={() => deleteHabit(activeHabit)}
                className="w-full flex items-center gap-3 px-3 py-2 text-error hover:bg-base-300 rounded-lg transition-colors"
              >
                <IoTrashBin className="w-5 h-5 shrink-0" />
                <span className="hidden sm:inline">Delete</span>
              </button>
            </>
          )}
        </div>
      </Portal>
    </>
  );
}