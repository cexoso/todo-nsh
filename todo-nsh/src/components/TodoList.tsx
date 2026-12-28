import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { Todo } from "todo-native";
import { activeTodos, completeTodo, selectTodo } from "../store";

function excerpt(body: string): string {
  const line = body.split("\n").find((part) => part.trim())?.trim() ?? "";
  return line.length > 72 ? `${line.slice(0, 72)}…` : line;
}

function priorityClass(priority: number): string {
  if (priority >= 6) return "bg-destructive/15 text-destructive";
  if (priority >= 3) return "bg-accent text-accent-foreground";
  return "bg-muted text-muted-foreground";
}

function TodoRow(props: { todo: Todo }) {
  const summary = excerpt(props.todo.body);
  return (
    <View class="flex-row items-stretch gap-2 rounded-xl border border-border bg-background p-2">
      <Button
        testID={`todo-${props.todo.id}`}
        accessibilityLabel={`打开 ${props.todo.title}`}
        onPress={() => selectTodo(props.todo.id)}
        class="flex-1 rounded-lg p-2 active:bg-muted"
      >
        <View class="gap-1">
          <Text class="font-medium text-foreground">{props.todo.title}</Text>
          <Text class="text-sm text-muted-foreground">{summary || "无详情"}</Text>
        </View>
      </Button>
      <View class="items-center justify-between gap-2">
        <Text class={`rounded-full px-2 py-1 text-xs font-semibold ${priorityClass(props.todo.priority)}`}>
          {`P${props.todo.priority}`}
        </Text>
        <Button
          testID={`complete-${props.todo.id}`}
          accessibilityLabel={`完成 ${props.todo.title}`}
          onPress={() => void completeTodo(props.todo.id)}
          class="rounded-full border border-border px-3 py-2 active:bg-muted"
        >
          <Text class="text-primary">✓</Text>
        </Button>
      </View>
    </View>
  );
}

export function TodoList() {
  return (
    <If
      when={activeTodos().length > 0}
      else={
        <View testID="empty-state" class="flex-1 items-center justify-center p-8">
          <Text class="text-muted-foreground">暂无待办，在上方输入内容快速创建</Text>
        </View>
      }
    >
      <Scroll testID="todo-list" class="flex-1">
        <View class="gap-2 p-1">
          <Each of={activeTodos()} key={(todo) => todo.id}>
            {(todo) => <TodoRow todo={todo()} />}
          </Each>
        </View>
      </Scroll>
    </If>
  );
}
