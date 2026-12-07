import { describe, expect, test } from "vitest";
import type { GatewayFailure, GatewayModel, ModelSettings } from "../src/backend.ts";
import { gatewayFailureText, gatewayNote, modelChoices } from "../src/modelChoices.ts";

const bare: ModelSettings = { families: {}, pickerRows: [], replaceBuiltInOptions: false, gateway: false };
const aliases = {
  heading: "别名",
  options: [
    { value: "fable", label: "Fable", detail: "fable" },
    { value: "opus", label: "Opus", detail: "opus" },
    { value: "sonnet", label: "Sonnet", detail: "sonnet" },
    { value: "haiku", label: "Haiku", detail: "haiku" },
  ],
};
/** What Magpie lists: ids of the form `<route>/<model>`, each with a display name. */
const magpie: GatewayModel[] = [
  { id: "claude/claude-opus-4-5", displayName: "Claude Opus 4.5" },
  { id: "grok/grok-4", displayName: "Grok 4" },
  { id: "claude/claude-haiku-4-5", displayName: "Claude Haiku 4.5" },
  { id: "plain-model" },
  { id: "gemini/gemini-2.5-pro", displayName: "gemini/gemini-2.5-pro" },
];
const headings = (groups: { heading: string }[]) => groups.map((group) => group.heading);

describe("the model choices", () => {
  // session-workspace::US-004/AC-09
  test("are the four aliases with their values in grey, and the model of the values shown when it is none of them", () => {
    expect(modelChoices("opus", bare)).toEqual({ groups: [aliases], gatewayOffered: 0 });
    expect(modelChoices("claude-sonnet-4-5[1m]", bare).groups).toEqual([
      { heading: "当前设置", options: [{ value: "claude-sonnet-4-5[1m]", label: "claude-sonnet-4-5[1m]" }] },
      aliases,
    ]);
  });

  test("give a family the model its ANTHROPIC_DEFAULT_<FAMILY>_MODEL names, under the family's label", () => {
    const { groups } = modelChoices("opus", { ...bare, families: { opus: "claude/claude-opus-4-5", haiku: "grok/grok-4" } });
    expect(groups).toEqual([
      { heading: "当前设置", options: [{ value: "opus", label: "opus" }] },
      {
        heading: "别名",
        options: [
          { value: "fable", label: "Fable", detail: "fable" },
          { value: "claude/claude-opus-4-5", label: "Opus", detail: "claude/claude-opus-4-5" },
          { value: "sonnet", label: "Sonnet", detail: "sonnet" },
          { value: "grok/grok-4", label: "Haiku", detail: "grok/grok-4" },
        ],
      },
    ]);
  });

  test("list the custom model option, labelled with its name or else its value, before the modelPicker rows, each labelled with its label or else its model", () => {
    const named = modelChoices("opus", {
      ...bare,
      customOption: { model: "my-model", name: "My model" },
      pickerRows: [{ model: "row-a", label: "Row A" }, { model: "row-b" }],
    });
    expect(named.groups[1]).toEqual({
      heading: "设置中的模型",
      options: [
        { value: "my-model", label: "My model", detail: "my-model" },
        { value: "row-a", label: "Row A", detail: "row-a" },
        { value: "row-b", label: "row-b", detail: "row-b" },
      ],
    });
    expect(modelChoices("opus", { ...bare, customOption: { model: "my-model" } }).groups[1]).toEqual({
      heading: "设置中的模型",
      options: [{ value: "my-model", label: "my-model", detail: "my-model" }],
    });
  });

  test("add the gateway's models one group per route in the order they are listed, the ids without a / in a last group 其他, each labelled with its display name and its id in grey, or its id alone", () => {
    const { groups, gatewayOffered } = modelChoices("opus", { ...bare, gateway: true }, magpie);
    expect(headings(groups)).toEqual(["别名", "claude", "grok", "gemini", "其他"]);
    expect(groups.slice(1)).toEqual([
      {
        heading: "claude",
        options: [
          { value: "claude/claude-opus-4-5", label: "Claude Opus 4.5", detail: "claude/claude-opus-4-5" },
          { value: "claude/claude-haiku-4-5", label: "Claude Haiku 4.5", detail: "claude/claude-haiku-4-5" },
        ],
      },
      { heading: "grok", options: [{ value: "grok/grok-4", label: "Grok 4", detail: "grok/grok-4" }] },
      { heading: "gemini", options: [{ value: "gemini/gemini-2.5-pro", label: "gemini/gemini-2.5-pro", detail: "gemini/gemini-2.5-pro" }] },
      { heading: "其他", options: [{ value: "plain-model", label: "plain-model" }] },
    ]);
    expect(gatewayOffered).toBe(5);
  });

  test("keep a value that more than one choice has only under its topmost choice, and show no group left without choices", () => {
    const { groups } = modelChoices(
      "opus",
      { ...bare, gateway: true, pickerRows: [{ model: "opus", label: "My Opus" }, { model: "claude/claude-opus-4-5" }] },
      [{ id: "claude/claude-opus-4-5", displayName: "Claude Opus 4.5" }],
    );
    expect(headings(groups)).toEqual(["别名", "设置中的模型"]);
    expect(groups[1]!.options).toEqual([{ value: "claude/claude-opus-4-5", label: "claude/claude-opus-4-5", detail: "claude/claude-opus-4-5" }]);
    expect(groups[0]!.options.find((option) => option.value === "opus")?.label).toBe("Opus");
  });

  test("keep only the values availableModels lists, ignoring case, and the model of the values shown besides", () => {
    const { groups, gatewayOffered } = modelChoices(
      "haiku",
      { ...bare, gateway: true, availableModels: ["Opus", "CLAUDE/claude-opus-4-5"] },
      magpie,
    );
    expect(groups).toEqual([
      { heading: "当前设置", options: [{ value: "haiku", label: "haiku" }] },
      { heading: "别名", options: [{ value: "opus", label: "Opus", detail: "opus" }] },
      { heading: "claude", options: [{ value: "claude/claude-opus-4-5", label: "Claude Opus 4.5", detail: "claude/claude-opus-4-5" }] },
    ]);
    expect(gatewayOffered).toBe(1);
    // An empty list is a list that was set: nothing is kept but the current setting.
    expect(modelChoices("opus", { ...bare, availableModels: [] }).groups).toEqual([
      { heading: "当前设置", options: [{ value: "opus", label: "opus" }] },
    ]);
  });

  test("offer only the model of the values shown and the modelPicker rows while replaceBuiltInOptions is set, and none of the gateway's", () => {
    const { groups, gatewayOffered } = modelChoices(
      "sonnet",
      { ...bare, replaceBuiltInOptions: true, gateway: true, customOption: { model: "my-model" }, pickerRows: [{ model: "row-a", label: "Row A" }] },
      magpie,
    );
    expect(groups).toEqual([
      { heading: "当前设置", options: [{ value: "sonnet", label: "sonnet" }] },
      { heading: "设置中的模型", options: [{ value: "row-a", label: "Row A", detail: "row-a" }] },
    ]);
    expect(gatewayOffered).toBe(0);
  });

  test("leave out a value the model pattern does not allow, whichever choice has it", () => {
    const { groups, gatewayOffered } = modelChoices(
      "opus",
      { ...bare, gateway: true, pickerRows: [{ model: "bad model" }, { model: "ok-row" }], families: { haiku: "haiku;touch x" } },
      [{ id: "grok/grok 4" }, { id: "grok/grok-4" }, { id: `grok/${"a".repeat(124)}` }],
    );
    expect(groups.flatMap((group) => group.options.map((option) => option.value))).toEqual([
      "fable", "opus", "sonnet", "ok-row", "grok/grok-4",
    ]);
    expect(gatewayOffered).toBe(1);
  });

  test("put an id that starts with / among the others, as it has no route", () => {
    const { groups } = modelChoices("opus", { ...bare, gateway: true }, [{ id: "/x" }]);
    expect(groups.at(-1)).toEqual({ heading: "其他", options: [{ value: "/x", label: "/x" }] });
  });
});

describe("what the card says of the gateway's models", () => {
  // session-workspace::US-004/AC-10
  test.each<{ failure: GatewayFailure; reason: string }>([
    { failure: { kind: "helper", text: "exit 1: no token" }, reason: "apiKeyHelper 运行失败（exit 1: no token）" },
    { failure: { kind: "timeout" }, reason: "模型网关 3 秒内没有应答" },
    { failure: { kind: "connect", text: "Connection refused" }, reason: "无法连接模型网关（Connection refused）" },
    { failure: { kind: "status", status: 401 }, reason: "模型网关返回 HTTP 401" },
    { failure: { kind: "notList" }, reason: "模型网关返回的不是模型列表" },
  ])("name why the models could not be had: $reason", ({ failure, reason }) => {
    expect(gatewayFailureText(failure)).toBe(reason);
    expect(gatewayNote({ kind: "failed", failure }, 0)).toBe(`未能取得模型列表：${reason}。`);
  });

  test("say nothing without a gateway, that it is fetching, and that it has no model to offer only once the list leaves none", () => {
    expect(gatewayNote({ kind: "none" }, 0)).toBeNull();
    expect(gatewayNote({ kind: "loading" }, 0)).toBe("正在获取模型列表…");
    expect(gatewayNote({ kind: "loaded" }, 3)).toBeNull();
    expect(gatewayNote({ kind: "loaded" }, 0)).toBe("模型网关没有可用的模型。");
  });
});
