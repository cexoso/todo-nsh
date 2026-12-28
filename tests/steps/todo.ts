import { expect, open } from "nsh/test";
import type { App } from "nsh/test";

const TEST_DATABASE_KEY = "todo-native.test-database";
let nextDatabase = 0;

export interface TodoApp {
  app: App;
  dialogText?: string;
  dialogSheet?: boolean;
  pendingDeleteLabel?: string;
  pendingDeleteDisabled?: boolean;
}

export interface TodoScenario extends TodoApp {
  entry: string;
  databaseName: string;
}

function newDatabaseName(): string {
  nextDatabase += 1;
  return `bdd-${Date.now()}-${nextDatabase}.sqlite3`;
}

function listedText(app: App, testID: string): string {
  return app.texts(`id:${testID}`)[0] ?? "";
}

async function waitForListed(app: App, testID: string, title: string) {
  await app.waitUntil(() => listedText(app, testID).includes(title));
}

async function waitForListedGone(app: App, testID: string, title: string) {
  await app.waitUntil(() => !listedText(app, testID).includes(title));
}

export async function givenEmptyTodoApp(entry: string): Promise<TodoScenario> {
  const databaseName = newDatabaseName();
  const app = await open(entry, {
    storage: { [TEST_DATABASE_KEY]: databaseName },
  });
  await app.waitFor("id:loading", { state: "gone" });
  return { app, entry, databaseName };
}

export function whenILookAtTheList({ app }: TodoApp) {
  expect(app.texts("id:empty-state")).toContain("暂无待办，在上方输入内容快速创建");
}

export function thenEmptyStateIsShown({ app }: TodoApp) {
  expect(app.texts("id:empty-state")).toContain("暂无待办，在上方输入内容快速创建");
  expect(app.texts("id:todo-list")).toEqual([]);
}

export async function whenITypeOnlyWhitespace({ app }: TodoApp) {
  await app.type("id:quick-add", "   ");
}

export function thenAddIsDisabledAndListEmpty({ app }: TodoApp) {
  expect(app.enabled("id:create-todo")).toBe(false);
  expect(app.texts("id:todo-list")).toEqual([]);
}

export async function whenICreateTodo({ app }: TodoApp, title: string) {
  await app.type("id:quick-add", title);
  await app.press("id:create-todo");
  await app.waitUntil(() => app.value("id:quick-add") === "");
  await waitForListed(app, "todo-list", title);
}

export function thenTodoWasCreated({ app }: TodoApp, title: string) {
  expect(listedText(app, "todo-list")).toContain(title);
  expect(app.value("id:quick-add")).toBe("");
  expect(app.value("id:detail-title")).toBe(title);
}

export async function whenIOpenTodo({ app }: TodoApp, title: string) {
  await app.press(`label:打开 ${title}`);
  await app.waitFor("id:todo-detail");
}

export async function whenIEditSelectedTodo(
  { app }: TodoApp,
  title: string,
  body: string,
  priority: number,
) {
  await app.clear("id:detail-title");
  await app.type("id:detail-title", title);
  await app.clear("id:detail-body");
  await app.type("id:detail-body", body);
  await app.press(`id:priority-${priority}`);
  await app.press("id:save-todo");
  await waitForListed(app, "todo-list", title);
}

export function thenTodoWasEdited({ app }: TodoApp, title: string, body: string) {
  expect(listedText(app, "todo-list")).toContain(title);
  expect(app.value("id:detail-body")).toBe(body);
  expect(app.texts("id:notice")).toContain("已保存修改");
}

export async function whenIClearSelectedTitle({ app }: TodoApp) {
  await app.clear("id:detail-title");
}

export function thenSaveIsDisabledAndTitleUnchanged({ app }: TodoApp, title: string) {
  expect(app.enabled("id:save-todo")).toBe(false);
  expect(listedText(app, "todo-list")).toContain(title);
}

export function thenListOrder({ app }: TodoApp, titles: string[]) {
  const text = listedText(app, "todo-list");
  const positions = titles.map((title) => text.indexOf(title));
  expect(positions.every((position) => position >= 0)).toBe(true);
  for (let i = 1; i < positions.length; i += 1) {
    expect(positions[i - 1]).toBeLessThan(positions[i]);
  }
}

export async function whenICompleteFromList({ app }: TodoApp, title: string) {
  await app.press(`label:完成 ${title}`);
  await waitForListedGone(app, "todo-list", title);
}

export async function whenISwitchToDone({ app }: TodoApp) {
  await app.press("id:tab-done");
}

export async function whenIOpenDoneTodo({ app }: TodoApp, title: string) {
  await app.press(`label:打开 ${title}`);
  await app.waitFor("id:done-detail");
}

export function thenDoneListContains({ app }: TodoApp, title: string) {
  expect(listedText(app, "done-list")).toContain(title);
}

export function thenDoneListIsEmpty({ app }: TodoApp) {
  expect(app.texts("id:empty-done").join("")).toContain("暂无已完成的待办");
}

export async function whenIRedoFromDone({ app }: TodoApp, title: string) {
  await app.press(`label:重做 ${title}`);
  await waitForListed(app, "todo-list", title);
}

export function thenActiveListContains({ app }: TodoApp, title: string) {
  expect(listedText(app, "todo-list")).toContain(title);
}

export async function whenIDeleteSelected(context: TodoApp, confirm: boolean) {
  const { app } = context;
  app.onDialog((dialog) => {
    context.dialogSheet = dialog.sheet;
    context.pendingDeleteLabel = app.texts("id:delete-selected").join(" ");
    context.pendingDeleteDisabled = !app.enabled("id:delete-selected");
    context.dialogText = [
      dialog.title,
      dialog.message,
      ...dialog.buttons,
    ].filter(Boolean).join(" ");
    return confirm ? "删除" : "取消";
  });
  await app.press("id:delete-selected");
  if (confirm) {
    await app.waitFor("id:detail-empty");
  } else {
    await app.waitFor("id:todo-detail");
  }
}

export async function whenIRestartTheApp(context: TodoScenario) {
  await context.app.quitRequest();
  const app = await open(context.entry, {
    storage: { [TEST_DATABASE_KEY]: context.databaseName },
  });
  await app.waitFor("id:loading", { state: "gone" });
  context.app = app;
}

export function thenDeleteDialogWasShown({ dialogText }: TodoApp) {
  expect(dialogText).toContain("删除待办？");
  expect(dialogText).toContain("取消");
  expect(dialogText).toContain("删除");
}

export function thenDeleteWaitsAsANativeAlert({
  dialogSheet,
  pendingDeleteLabel,
  pendingDeleteDisabled,
}: TodoApp) {
  expect(dialogSheet).toBe(false);
  expect(pendingDeleteLabel).toContain("确认中…");
  expect(pendingDeleteDisabled).toBe(true);
}

export function thenTodoStillVisible({ app }: TodoApp, title: string) {
  expect(listedText(app, "todo-list")).toContain(title);
}

export async function thenTodoWasDeleted({ app }: TodoApp, title: string) {
  await waitForListedGone(app, "todo-list", title);
  expect(app.texts("id:detail-empty").join("")).toContain("选择一条待办查看详情");
}
