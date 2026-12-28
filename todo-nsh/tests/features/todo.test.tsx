import { feature, scenario } from "../bdd";
import {
  givenEmptyTodoApp,
  thenActiveListContains,
  thenAddIsDisabledAndListEmpty,
  thenDeleteDialogWasShown,
  thenDeleteWaitsAsANativeAlert,
  thenDoneListIsEmpty,
  thenDoneListContains,
  thenEmptyStateIsShown,
  thenListOrder,
  thenSaveIsDisabledAndTitleUnchanged,
  thenTodoStillVisible,
  thenTodoWasCreated,
  thenTodoWasDeleted,
  thenTodoWasEdited,
  whenICompleteFromList,
  whenICreateTodo,
  whenIClearSelectedTitle,
  whenIDeleteSelected,
  whenIEditSelectedTodo,
  whenILookAtTheList,
  whenIOpenDoneTodo,
  whenIOpenTodo,
  whenIRedoFromDone,
  whenIRestartTheApp,
  whenISwitchToDone,
  whenITypeOnlyWhitespace,
} from "../steps/todo";

const APP = "../../App.tsx";

feature("本地待办核心行为", () => {
  scenario("空数据库显示引导", {
    given: () => givenEmptyTodoApp(APP),
    when: whenILookAtTheList,
    then: thenEmptyStateIsShown,
  });

  scenario("空白输入不能创建待办", {
    given: () => givenEmptyTodoApp(APP),
    when: whenITypeOnlyWhitespace,
    then: thenAddIsDisabledAndListEmpty,
  });

  scenario("创建后立即看到待办", {
    given: () => givenEmptyTodoApp(APP),
    when: ({ app }) => whenICreateTodo({ app }, "买牛奶"),
    then: ({ app }) => thenTodoWasCreated({ app }, "买牛奶"),
  });

  scenario("编辑标题、正文和优先级", {
    given: async () => {
      const context = await givenEmptyTodoApp(APP);
      await whenICreateTodo(context, "买牛奶");
      return context;
    },
    when: ({ app }) => whenIEditSelectedTodo({ app }, "买酸奶", "无糖，两盒", 6),
    then: ({ app }) => thenTodoWasEdited({ app }, "买酸奶", "无糖，两盒"),
  });

  scenario("清空标题后不能保存", {
    given: async () => {
      const context = await givenEmptyTodoApp(APP);
      await whenICreateTodo(context, "保留标题");
      return context;
    },
    when: ({ app }) => whenIClearSelectedTitle({ app }),
    then: ({ app }) => thenSaveIsDisabledAndTitleUnchanged({ app }, "保留标题"),
  });

  scenario("高优先级排在前面", {
    given: async () => {
      const context = await givenEmptyTodoApp(APP);
      await whenICreateTodo(context, "低优先级任务");
      await whenIEditSelectedTodo(context, "低优先级任务", "", 2);
      return context;
    },
    when: async ({ app }) => {
      await whenICreateTodo({ app }, "高优先级任务");
      await whenIOpenTodo({ app }, "高优先级任务");
      await whenIEditSelectedTodo({ app }, "高优先级任务", "", 6);
      await whenICreateTodo({ app }, "中优先级任务");
      await whenIOpenTodo({ app }, "中优先级任务");
      await whenIEditSelectedTodo({ app }, "中优先级任务", "", 3);
    },
    then: ({ app }) => thenListOrder({ app }, ["高优先级任务", "中优先级任务", "低优先级任务"]),
  });

  scenario("完成后移动到已完成列表", {
    given: async () => {
      const context = await givenEmptyTodoApp(APP);
      await whenICreateTodo(context, "交周报");
      return context;
    },
    when: ({ app }) => whenICompleteFromList({ app }, "交周报"),
    then: async ({ app }) => {
      await whenISwitchToDone({ app });
      thenDoneListContains({ app }, "交周报");
    },
  });

  scenario("重做会创建新的待办并保留完成记录", {
    given: async () => {
      const context = await givenEmptyTodoApp(APP);
      await whenICreateTodo(context, "交周报");
      await whenICompleteFromList(context, "交周报");
      await whenISwitchToDone(context);
      return context;
    },
    when: ({ app }) => whenIRedoFromDone({ app }, "交周报"),
    then: async ({ app }) => {
      thenActiveListContains({ app }, "交周报");
      await whenISwitchToDone({ app });
      thenDoneListContains({ app }, "交周报");
    },
  });

  scenario("取消删除不会改变数据", {
    given: async () => {
      const context = await givenEmptyTodoApp(APP);
      await whenICreateTodo(context, "不要删除我");
      await whenIOpenTodo(context, "不要删除我");
      return context;
    },
    when: (context) => whenIDeleteSelected(context, false),
    then: (context) => {
      thenDeleteDialogWasShown(context);
      thenTodoStillVisible(context, "不要删除我");
    },
  });

  scenario("删除确认期间给出明确等待反馈", {
    given: async () => {
      const context = await givenEmptyTodoApp(APP);
      await whenICreateTodo(context, "等待确认");
      await whenIOpenTodo(context, "等待确认");
      return context;
    },
    when: (context) => whenIDeleteSelected(context, false),
    then: (context) => {
      thenDeleteDialogWasShown(context);
      thenDeleteWaitsAsANativeAlert(context);
    },
  });

  scenario("确认删除会移除待办", {
    given: async () => {
      const context = await givenEmptyTodoApp(APP);
      await whenICreateTodo(context, "确定删除");
      await whenIOpenTodo(context, "确定删除");
      return context;
    },
    when: (context) => whenIDeleteSelected(context, true),
    then: ({ app }) => thenTodoWasDeleted({ app }, "确定删除"),
  });

  scenario("已完成项也可以删除", {
    given: async () => {
      const context = await givenEmptyTodoApp(APP);
      await whenICreateTodo(context, "已完成但不再需要");
      await whenICompleteFromList(context, "已完成但不再需要");
      await whenISwitchToDone(context);
      await whenIOpenDoneTodo(context, "已完成但不再需要");
      return context;
    },
    when: (context) => whenIDeleteSelected(context, true),
    then: ({ app }) => {
      thenDoneListIsEmpty({ app });
    },
  });

  scenario("重启应用后待办仍然存在", {
    given: async () => {
      const context = await givenEmptyTodoApp(APP);
      await whenICreateTodo(context, "重启后仍存在");
      return context;
    },
    when: whenIRestartTheApp,
    then: ({ app }) => thenActiveListContains({ app }, "重启后仍存在"),
  });
});
