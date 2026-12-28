import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { Todo } from "todo-native";
import { completedTodos, redoTodo, selectTodo } from "../store";

function DoneRow(props: { todo: Todo }) {
  return (
    <View class="flex-row items-stretch gap-2 rounded-xl border border-border bg-background p-2">
      <Button
        testID={`done-${props.todo.id}`}
        accessibilityLabel={`打开 ${props.todo.title}`}
        onPress={() => selectTodo(props.todo.id)}
        class="flex-1 rounded-lg p-2 active:bg-muted"
      >
        <View class="gap-1">
          <Text class="font-medium text-muted-foreground line-through">{props.todo.title}</Text>
          <Text class="text-xs text-muted-foreground">已完成，可重做</Text>
        </View>
      </Button>
      <Button
        testID={`redo-${props.todo.id}`}
        accessibilityLabel={`重做 ${props.todo.title}`}
        onPress={() => void redoTodo(props.todo.id)}
        class="rounded-lg border border-border px-3 py-2 active:bg-muted"
      >
        <Text class="text-primary">重做</Text>
      </Button>
    </View>
  );
}

export function DoneList() {
  return (
    <If
      when={completedTodos().length > 0}
      else={
        <View testID="empty-done" class="flex-1 items-center justify-center p-8">
          <Text class="text-muted-foreground">暂无已完成的待办</Text>
        </View>
      }
    >
      <Scroll testID="done-list" class="flex-1">
        <View class="gap-2 p-1">
          <Each of={completedTodos()} key={(todo) => todo.id}>
            {(todo) => <DoneRow todo={todo()} />}
          </Each>
        </View>
      </Scroll>
    </If>
  );
}
