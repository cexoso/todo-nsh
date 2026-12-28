import { batch, computed, signal } from "nsh";
import { Todos, type Todo } from "todo-native";

export type TodoView = "todo" | "done";

const active = signal<Todo[]>([]);
const completed = signal<Todo[]>([]);
const viewState = signal<TodoView>("todo");
const selectedId = signal<number | null>(null);
const loading = signal(true);
const busy = signal(false);
const errorMessage = signal("");
const notice = signal("");

let initialized = false;

const current = computed<Todo | null>(() => {
  const id = selectedId();
  if (id === null) return null;
  return active().find((todo) => todo.id === id)
    ?? completed().find((todo) => todo.id === id)
    ?? null;
});

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function refreshLists() {
  try {
    const [todos, done] = await Promise.all([Todos.listTodos(), Todos.listDone()]);
    batch(() => {
      active.set(todos);
      completed.set(done);
      const id = selectedId();
      if (
        id !== null
        && !todos.some((todo) => todo.id === id)
        && !done.some((todo) => todo.id === id)
      ) {
        selectedId.set(null);
      }
    });
  } catch (error) {
    errorMessage.set(errorText(error));
  }
}

async function run<T>(action: () => Promise<T>): Promise<T | null> {
  busy.set(true);
  errorMessage.set("");
  try {
    return await action();
  } catch (error) {
    errorMessage.set(errorText(error));
    return null;
  } finally {
    busy.set(false);
  }
}

export function initialize() {
  if (initialized) return;
  initialized = true;
  void (async () => {
    await refreshLists();
    loading.set(false);
  })();
}

export function activeTodos() {
  return active();
}

export function completedTodos() {
  return completed();
}

export function currentTodo() {
  return current();
}

export function currentView() {
  return viewState();
}

export function isLoading() {
  return loading();
}

export function isBusy() {
  return busy();
}

export function error() {
  return errorMessage();
}

export function latestNotice() {
  return notice();
}

export function selectView(view: TodoView) {
  batch(() => {
    viewState.set(view);
    selectedId.set(null);
  });
}

export function selectTodo(id: number | null) {
  selectedId.set(id);
}

export async function createTodo(title: string): Promise<Todo | null> {
  const trimmed = title.trim();
  if (!trimmed) {
    errorMessage.set("请输入待办内容");
    return null;
  }
  const created = await run(() => Todos.createTodo(trimmed, "", 0));
  if (!created) return null;
  notice.set("已创建待办");
  await refreshLists();
  selectTodo(created.id);
  return created;
}

export async function saveCurrentTodo(
  title: string,
  body: string,
  priority: number,
): Promise<Todo | null> {
  const todo = current();
  if (!todo || todo.status === "done") return null;
  if (!title.trim()) {
    errorMessage.set("待办标题不能为空");
    return null;
  }
  const updated = await run(() => Todos.updateTodo(todo.id, title.trim(), body, priority));
  if (!updated) return null;
  notice.set("已保存修改");
  await refreshLists();
  selectTodo(updated.id);
  return updated;
}

export async function completeTodo(id: number) {
  const done = await run(() => Todos.completeTodo(id));
  if (!done) return;
  notice.set("已完成，已移入已完成列表");
  await refreshLists();
  selectTodo(null);
}

export async function redoTodo(id: number) {
  const redone = await run(() => Todos.redoTodo(id));
  if (!redone) return;
  notice.set("已复制到待办列表");
  batch(() => viewState.set("todo"));
  await refreshLists();
  selectTodo(redone.id);
}

export async function removeTodo(id: number) {
  const removed = await run(() => Todos.deleteTodo(id));
  if (!removed) return;
  batch(() => {
    active.set(active().filter((todo) => todo.id !== id));
    completed.set(completed().filter((todo) => todo.id !== id));
    if (selectedId() === id) selectedId.set(null);
    notice.set("已删除待办");
  });
}
