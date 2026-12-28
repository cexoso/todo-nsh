import { effect, mount } from "nsh";
import { Window } from "nsh/desktop";
import { TodoPage } from "./src/pages/TodoPage";
import { initialize } from "./src/store";

function App() {
  effect(() => {
    void initialize();
  });

  return (
    <Window id="main" title="待办" defaultSize={{ width: 980, height: 720 }}>
      <TodoPage />
    </Window>
  );
}

mount(() => <App />);
