import { Text } from "nsh";
import { Button } from "nsh/base";

export type ButtonTone = "primary" | "secondary" | "ghost" | "danger";

export interface AppButtonProps {
  label: string;
  onPress: () => void;
  tone?: ButtonTone;
  testID?: string;
  disabled?: boolean;
  selected?: boolean;
  accessibilityLabel?: string;
  grow?: boolean;
}

export function AppButton(props: AppButtonProps) {
  const tone = props.tone ?? "secondary";
  const shell = tone === "primary"
    ? "rounded-lg bg-primary px-4 py-2 active:opacity-70"
    : tone === "danger"
      ? "rounded-lg bg-destructive px-4 py-2 active:opacity-70"
      : tone === "ghost"
        ? "rounded-lg px-3 py-2 active:bg-muted"
        : "rounded-lg border border-border bg-background px-4 py-2 active:bg-muted";
  const text = tone === "primary"
    ? "text-primary-foreground"
    : tone === "danger"
      ? "text-background"
      : "text-foreground";

  return (
    <Button
      testID={props.testID}
      disabled={props.disabled}
      selected={props.selected}
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      class={`${shell} ${props.grow ? "flex-1" : ""} ${props.disabled ? "opacity-40" : ""}`}
    >
      <Text class={`${text} text-sm font-medium`}>{props.label}</Text>
    </Button>
  );
}
