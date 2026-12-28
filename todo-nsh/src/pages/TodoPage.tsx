import { Text, View } from "nsh";
import { DoneList } from "../components/DoneList";
import { QuickAdd } from "../components/QuickAdd";
import { TodoDetail } from "../components/TodoDetail";
import { TodoList } from "../components/TodoList";
import { ViewTabs } from "../components/ViewTabs";
import {
  activeTodos,
  completedTodos,
  currentView,
  error,
  isLoading,
  latestNotice,
} from "../store";

export function TodoPage() {
  return (
    <View
      class="flex-1 gap-3 bg-background p-4"
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <View class="flex-row items-end justify-between gap-3">
        <View class="gap-1">
          <Text class="text-2xl font-semibold text-foreground">待办</Text>
          <Text class="text-sm text-muted-foreground">TSX 界面 · Rust SQLite 持久化</Text>
        </View>
        <Text class="text-sm text-muted-foreground">
          {`${activeTodos().length} 待办 · ${completedTodos().length} 已完成`}
        </Text>
      </View>

      <QuickAdd />
      <ViewTabs />

      {error() ? (
        <View testID="error-banner" class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2">
          <Text class="text-sm text-destructive">{error()}</Text>
        </View>
      ) : null}
      {latestNotice() ? (
        <Text testID="notice" class="text-xs text-muted-foreground">{latestNotice()}</Text>
      ) : null}

      <View class="flex-1 flex-col gap-3 md:flex-row" style={{ minHeight: 0 }}>
        <View class="flex-1 gap-2 rounded-xl border border-border bg-muted/30 p-3" style={{ minHeight: 0 }}>
          <Text class="text-sm font-semibold text-foreground">
            {currentView() === "todo" ? "正在进行" : "已经完成"}
          </Text>
          {isLoading() ? (
            <View testID="loading" class="flex-1 items-center justify-center">
              <Text class="text-muted-foreground">正在读取 SQLite…</Text>
            </View>
          ) : currentView() === "todo" ? <TodoList /> : <DoneList />}
        </View>

        <View class="w-full rounded-xl border border-border bg-background md:w-[360px]" style={{ minHeight: 280 }}>
          <TodoDetail />
        </View>
      </View>
    </View>
  );
}
