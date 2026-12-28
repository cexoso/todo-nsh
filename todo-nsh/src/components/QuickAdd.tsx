import { Text, View, signal } from "nsh";
import { Input } from "nsh/base";
import { createTodo, isBusy } from "../store";
import { AppButton } from "../ui/AppButton";

export function QuickAdd() {
  const draft = signal("");

  const submit = async () => {
    if (!draft().trim() || isBusy()) return;
    const created = await createTodo(draft());
    if (created) draft.set("");
  };

  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <Input
          testID="quick-add"
          value={draft()}
          onChange={({ value }) => draft.set(value)}
          onSubmit={() => void submit()}
          placeholder="输入内容，回车快速创建待办"
          autoFocus
          class="flex-1 rounded-lg border border-input bg-background px-3 py-2 text-foreground"
        />
        <AppButton
          testID="create-todo"
          label="添加"
          tone="primary"
          disabled={!draft().trim() || isBusy()}
          onPress={() => void submit()}
        />
      </View>
      <Text class="text-xs text-muted-foreground">回车创建 · 数据保存在本机 SQLite</Text>
    </View>
  );
}
