import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { activeTodos, completedTodos, currentView, selectView } from "../store";

function Tab(props: { id: string; label: string; selected: boolean; onPress: () => void }) {
  return (
    <Button
      testID={props.id}
      selected={props.selected}
      onPress={props.onPress}
      role="tab"
      class={`rounded-lg px-3 py-2 active:bg-muted ${props.selected ? "bg-muted" : ""}`}
    >
      <Text class={`text-sm ${props.selected ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
        {props.label}
      </Text>
    </Button>
  );
}

export function ViewTabs() {
  return (
    <View class="flex-row gap-1">
      <Tab
        id="tab-todo"
        label={`待办 ${activeTodos().length}`}
        selected={currentView() === "todo"}
        onPress={() => selectView("todo")}
      />
      <Tab
        id="tab-done"
        label={`已完成 ${completedTodos().length}`}
        selected={currentView() === "done"}
        onPress={() => selectView("done")}
      />
    </View>
  );
}
