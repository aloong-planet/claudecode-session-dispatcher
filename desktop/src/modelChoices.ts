// The worker settings card's model choices: what the drop-down offers, in which groups and order, and what the card
// says of the model gateway's models (session-workspace::US-004/AC-09, session-workspace::US-004/AC-10).

import type { GatewayFailure, GatewayModel, ModelSettings } from "./backend.ts";
import { modelAllowed } from "./workerSettings.ts";

/** A choice: its `value` is the model saved; its `detail`, when there is one, is shown beside the label in grey. */
export type Choice = { value: string; label: string; detail?: string };

export type ChoiceGroup = { heading: string; options: Choice[] };

const FAMILIES = [
  ["fable", "Fable"],
  ["opus", "Opus"],
  ["sonnet", "Sonnet"],
  ["haiku", "Haiku"],
] as const;

/** Aliases and settings rows show the ID in grey even when the label falls back to that ID. */
function choice(value: string, label?: string): Choice {
  return { value, label: label ?? value, detail: value };
}

/** The gateway's models in groups, one per part of the id before its first `/`, in the order they first appear. */
function gatewayGroups(models: readonly GatewayModel[]): ChoiceGroup[] {
  const routes = new Map<string, Choice[]>();
  const others: Choice[] = [];
  for (const { id, displayName } of models) {
    const slash = id.indexOf("/");
    const entry = displayName === undefined ? { value: id, label: id } : choice(id, displayName);
    if (slash <= 0) {
      others.push(entry);
      continue;
    }
    const route = id.slice(0, slash);
    routes.set(route, [...(routes.get(route) ?? []), entry]);
  }
  return [...[...routes].map(([heading, options]) => ({ heading, options })), { heading: "其他", options: others }];
}

/**
 * The model choices for the model `current` read on opening and the card's selection (session-workspace::US-004/AC-09), and how many of them
 * are the gateway's models. `gateway` holds the models the gateway listed so far.
 */
export function modelChoices(
  current: string,
  settings: ModelSettings,
  gateway: readonly GatewayModel[] = [],
  selected = current,
): { groups: ChoiceGroup[]; gatewayOffered: number } {
  const { families, customOption, pickerRows, replaceBuiltInOptions, availableModels } = settings;
  const pickerChoices = pickerRows.map((row) => choice(row.model, row.label));
  const candidates: { group: ChoiceGroup; gateway: boolean }[] = replaceBuiltInOptions
    ? [{ group: { heading: "设置中的模型", options: pickerChoices }, gateway: false }]
    : [
        {
          group: {
            heading: "别名",
            options: FAMILIES.map(([family, label]) => choice(families[family] ?? family, label)),
          },
          gateway: false,
        },
        {
          group: {
            heading: "设置中的模型",
            options: [...(customOption ? [choice(customOption.model, customOption.name)] : []), ...pickerChoices],
          },
          gateway: false,
        },
        ...gatewayGroups(gateway).map((group) => ({ group, gateway: true })),
      ];

  const listed = availableModels && new Set(availableModels.map((model) => model.toLowerCase()));
  const seen = new Set<string>();
  let gatewayOffered = 0;
  const groups = candidates
    .map(({ group, gateway: fromGateway }) => ({
      heading: group.heading,
      options: group.options.filter((option) => {
        if (seen.has(option.value) || !modelAllowed(option.value)) return false;
        seen.add(option.value);
        if (listed && !listed.has(option.value.toLowerCase())) return false;
        if (fromGateway) gatewayOffered += 1;
        return true;
      }),
    }))
    .filter((group) => group.options.length > 0);

  const offeredValues = new Set(groups.flatMap((group) => group.options.map((option) => option.value)));
  const retained = [...new Set([current, selected])].filter(value => !offeredValues.has(value));
  if (retained.length) groups.unshift({ heading: "当前设置", options: retained.map(value => ({ value, label: value })) });
  return { groups, gatewayOffered };
}

/** What the card knows of its request for the gateway's models. */
export type GatewayState =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "failed"; failure: GatewayFailure }
  | { kind: "loaded" };

/** The reason the gateway's models could not be had (session-workspace::US-004/AC-10). */
export function gatewayFailureText(failure: GatewayFailure): string {
  switch (failure.kind) {
    case "helper":
      return `apiKeyHelper 运行失败（${failure.text}）`;
    case "timeout":
      return "模型网关 3 秒内没有应答";
    case "connect":
      return `无法连接模型网关（${failure.text}）`;
    case "status":
      return `模型网关返回 HTTP ${failure.status}`;
    case "notList":
      return "模型网关返回的不是模型列表";
  }
}

/** The line below the drop-down, or none (session-workspace::US-004/AC-03, session-workspace::US-004/AC-10). */
export function gatewayNote(state: GatewayState, gatewayOffered: number): string | null {
  switch (state.kind) {
    case "none":
      return null;
    case "loading":
      return "正在获取模型列表…";
    case "failed":
      return `未能取得模型列表：${gatewayFailureText(state.failure)}。`;
    case "loaded":
      return gatewayOffered === 0 ? "模型网关没有可用的模型。" : null;
  }
}
