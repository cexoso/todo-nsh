import { Text, View, signal } from "nsh";
import { AlertDialog, Button, Input } from "nsh/base";
import type { Todo } from "todo-native";
import {
  currentTodo,
  isBusy,
  redoTodo,
  removeTodo,
  saveCurrentTodo,
  selectTodo,
  completeTodo,
} from "../store";
import { AppButton } from "../ui/AppButton";

const PRIORITIES = [0, 1, 2, 3, 4, 5, 6, 7];

function priorityText(priority: number): string {
  return priority >= 6 ? "高" : priority >= 3 ? "中" : "普通";
}

function DeleteTodoAction(props: { todo: Todo; disabled?: boolean }) {
  const opening = signal(false);
  const deleting = signal(false);

  const confirm = async () => {
    if (opening() || deleting()) return;
    opening.set(true);
    try {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const { action } = await AlertDialog.show({
        title: "删除待办？",
        description: `“${props.todo.title}”删除后无法恢复。`,
        actions: [
          { id: "cancel", label: "取消", role: "cancel" },
          { id: "delete", label: "删除", role: "destructive" },
        ],
      });
      if (action !== "delete") return;
      deleting.set(true);
      await removeTodo(props.todo.id);
    } finally {
      opening.set(false);
      deleting.set(false);
    }
  };

  return (
    <AppButton
      testID="delete-selected"
      label={deleting() ? "删除中…" : opening() ? "确认中…" : "删除"}
      tone="danger"
      disabled={props.disabled || opening() || deleting()}
      onPress={() => void confirm()}
    />
  );
}

function EmptyDetail() {
  return (
    <View testID="detail-empty" class="flex-1 items-center justify-center gap-2 p-6">
      <Text class="font-medium text-foreground">选择一条待办查看详情</Text>
      <Text class="text-center text-sm text-muted-foreground">可以编辑标题、Markdown 正文和优先级。</Text>
    </View>
  );
}

export function TodoDetail() {
  return (
    <If when={currentTodo()} else={<EmptyDetail />}>
      {(todo) => (
        <Each of={[todo()]} key={(selected) => selected.id}>
          {(selected) => selected().status === "done"
            ? <DoneDetail todo={selected()} />
            : <TodoEditor todo={selected()} />}
        </Each>
      )}
    </If>
  );
}

function DoneDetail(props: { todo: Todo }) {
  return (
    <View testID="done-detail" class="flex-1 gap-3 p-4">
      <View class="gap-1">
        <Text class="text-xs font-semibold uppercase text-muted-foreground">已完成</Text>
        <Text class="text-xl font-semibold text-foreground">{props.todo.title}</Text>
        <Text class="text-xs text-muted-foreground">
          {`优先级 P${props.todo.priority} · ${priorityText(props.todo.priority)}`}
        </Text>
      </View>
      <Text class="flex-1 text-foreground">{props.todo.body || "没有正文"}</Text>
      <View class="flex-row gap-2">
        <AppButton label="重做这项" tone="primary" grow onPress={() => void redoTodo(props.todo.id)} />
        <DeleteTodoAction todo={props.todo} />
      </View>
    </View>
  );
}

function TodoEditor(props: { todo: Todo }) {
  const title = signal(props.todo.title);
  const body = signal(props.todo.body);
  const priority = signal(props.todo.priority);

  const save = async () => {
    await saveCurrentTodo(title(), body(), priority());
  };

  return (
    <View testID="todo-detail" class="flex-1 gap-3 p-4">
      <View class="flex-row items-center justify-between">
        <Text class="text-xs font-semibold uppercase text-muted-foreground">待办详情</Text>
        <Button onPress={() => selectTodo(null)} class="rounded-md px-2 py-1 active:bg-muted">
          <Text class="text-xs text-muted-foreground">关闭</Text>
        </Button>
      </View>

      <Input
        testID="detail-title"
        value={title()}
        onChange={({ value }) => title.set(value)}
        placeholder="待办标题"
        class="rounded-lg border border-input bg-background px-3 py-2 text-lg font-semibold text-foreground"
      />

      <Input
        testID="detail-body"
        value={body()}
        onChange={({ value }) => body.set(value)}
        placeholder="写点详情，支持 Markdown 文本"
        multiline
        class="min-h-[120px] rounded-lg border border-input bg-background px-3 py-2 text-foreground"
      />

      <View class="gap-2">
        <Text class="text-xs font-medium text-muted-foreground">优先级</Text>
        <View class="flex-row flex-wrap gap-1">
          {PRIORITIES.map((value) => (
            <Button
              testID={`priority-${value}`}
              selected={priority() === value}
              onPress={() => priority.set(value)}
              class={`rounded-md border border-border px-2 py-1 active:bg-muted ${priority() === value ? "bg-muted" : ""}`}
            >
              <Text class="text-xs text-foreground">{`P${value}`}</Text>
            </Button>
          ))}
        </View>
      </View>

      <View class="flex-row gap-2">
        <AppButton
          testID="save-todo"
          label={isBusy() ? "保存中…" : "保存"}
          tone="primary"
          grow
          disabled={isBusy() || !title().trim()}
          onPress={() => void save()}
        />
        <AppButton
          testID="complete-selected"
          label="完成"
          onPress={() => void completeTodo(props.todo.id)}
          disabled={isBusy()}
        />
        <DeleteTodoAction todo={props.todo} disabled={isBusy()} />
      </View>
    </View>
  );
}
