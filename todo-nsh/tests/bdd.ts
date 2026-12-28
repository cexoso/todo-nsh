import { describe, test } from "nsh/test";

export interface Scenario<T> {
  given: () => Promise<T> | T;
  when?: (context: T) => Promise<void> | void;
  then: (context: T) => Promise<void> | void;
}

export function feature(name: string, scenarios: () => void) {
  describe(name, scenarios);
}

export function scenario<T>(name: string, steps: Scenario<T>) {
  test(name, async () => {
    const context = await steps.given();
    await steps.when?.(context);
    await steps.then(context);
  });
}
