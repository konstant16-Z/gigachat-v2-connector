/**
 * Unit tests: normalized model → GigaChat V2 request.
 */
import { describe, expect, test } from "bun:test";
import type { NormalizedRequest } from "../../src/core/types";
import { normalizedToGigaChatV2 } from "../../src/translation/normalized-to-gigachat-v2";
import { basicChatNormalized, jsonSchemaNormalized } from "../fixtures/requests/normalized";

describe("normalized-to-gigachat-v2", () => {
  test("throws a controlled error when model is missing", () => {
    expect(() => normalizedToGigaChatV2({ messages: [] })).toThrow(
      /refusing to guess a default model/,
    );
  });

  test("maps text, tool results and tool calls into keyed V2 content items", () => {
    const v2 = normalizedToGigaChatV2(basicChatNormalized);
    expect(v2.model).toBe("GigaChat-2-Max");
    expect(v2.stream).toBe(false);

    // assistant message: text + function_call (arguments object — live API)
    const assistant = v2.messages[2];
    expect(assistant.content).toEqual([
      { text: "I will check the weather service." },
      { function_call: { name: "get_weather", arguments: { city: "Moscow" } } },
    ]);

    // tool message maps to role "tool" (live API accepts "function" on GigaChat-2-Max but "function"→422 on GigaChat-3-Ultra;
    // the result is a JSON value wrapped in a string (spec + live API 400 on
    // raw text with "invalid function result … JSON parse error")
    const tool = v2.messages[3];
    expect(tool.role).toBe("tool");
    expect(tool.content).toEqual([
      {
        function_result: {
          name: "get_weather",
          result: JSON.stringify('{"temp":-5,"unit":"C"}'),
        },
      },
    ]);
  });

  test("maps state to request-side functions_state_id when a message carries it", () => {
    const v2 = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "hi" }],
          stateId: "state-zzz",
        },
      ],
    });
    expect(v2.messages[0].functions_state_id).toBe("state-zzz");
  });

  test("maps model_options from normalized sampling params", () => {
    const v2 = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [],
      temperature: 0.5,
      topP: 0.8,
      maxTokens: 256,
      repetitionPenalty: 1.1,
    });
    expect(v2.model_options).toEqual({
      temperature: 0.5,
      top_p: 0.8,
      max_tokens: 256,
      repetition_penalty: 1.1,
    });
  });

  test("maps json_schema response_format into model_options.response_format", () => {
    const v2 = normalizedToGigaChatV2(jsonSchemaNormalized);
    expect(v2.model_options?.response_format).toEqual({
      type: "json_schema",
      schema: { type: "object", properties: { date: { type: "string" } } },
      strict: true,
    });
    expect(v2.tool_config).toEqual({ mode: "forced", function_name: "echo" });
    // Fixture carries reasoning; V2 has no reasoning field, so the wire must
    // contain neither a reasoning key nor any reasoning-shaped field.
    expect(JSON.stringify(v2)).not.toContain("reasoning");
  });

  test("forced tool_choice on a known builtin maps to tool_name (not function_name)", () => {
    const v2 = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      toolChoice: { functionName: "web_search" },
    });
    expect(v2.tool_config).toEqual({ mode: "forced", tool_name: "web_search" });
  });

  test('text response_format maps to {type:"text"}', () => {
    const v2 = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      responseFormat: { type: "text" },
    });
    expect(v2.model_options?.response_format).toEqual({ type: "text" });
  });

  test("json_object is not representable in V2 → controlled error (live: 400)", () => {
    expect(() =>
      normalizedToGigaChatV2({
        model: "GigaChat-2-Max",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        responseFormat: { type: "json_object" },
      }),
    ).toThrow(/json_object.*not representable in V2/s);
  });

  test("json_schema without schema → controlled error (live: 400)", () => {
    expect(() =>
      normalizedToGigaChatV2({
        model: "GigaChat-2-Max",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        responseFormat: { type: "json_schema" },
      }),
    ).toThrow(/json_schema.*requires a schema/s);
  });

  test("complex json_schema passes through verbatim (nested/array/enum/required/additionalProperties)", () => {
    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["name", "tags", "meta", "kind"],
      properties: {
        name: { type: "string" },
        kind: { enum: ["a", "b", "c"] },
        tags: { type: "array", items: { type: "string" } },
        meta: {
          type: "object",
          required: ["x"],
          properties: { x: { type: "number" }, nested: { type: "boolean" } },
        },
      },
    };
    const v2 = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      responseFormat: { type: "json_schema", schema, strict: false },
    });
    expect(v2.model_options?.response_format).toEqual({
      type: "json_schema",
      schema,
      strict: false,
    });
  });

  test("reasoning (effort) is dropped at the V2 boundary — V2 has no reasoning field", () => {
    const v2 = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      reasoning: { effort: "low" },
      temperature: 0.5,
    });
    expect(v2.model_options).toEqual({ temperature: 0.5 });
    expect(JSON.stringify(v2)).not.toContain("reasoning");
  });

  test("reasoning (think budget) is dropped at the V2 boundary", () => {
    const v2 = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      reasoning: { think: { budgetTokens: 800 } },
    });
    expect(v2.model_options).toBeUndefined();
    expect(JSON.stringify(v2)).not.toContain("reasoning");
  });

  test("reasoning + tools + streaming: tools intact, no reasoning on the wire", () => {
    const v2 = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      reasoning: { effort: "high" },
      tools: [{ name: "echo", description: "Echo", parameters: { type: "object" } }],
      stream: true,
    });
    expect(v2.stream).toBe(true);
    expect(v2.tools).toEqual([
      {
        functions: {
          specifications: [{ name: "echo", description: "Echo", parameters: { type: "object" } }],
        },
      },
    ]);
    expect(JSON.stringify(v2)).not.toContain("reasoning");
  });

  test("maps tool_choice none to tool_config.mode none", () => {
    const v2 = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [],
      toolChoice: "none",
    });
    expect(v2.tool_config).toEqual({ mode: "none" });
  });

  test("defaults tool_config.mode to auto when tools are declared", () => {
    const v2 = normalizedToGigaChatV2(basicChatNormalized);
    expect(v2.tool_config).toEqual({ mode: "auto" });
    expect(v2.tools).toEqual([
      {
        functions: {
          specifications: [
            {
              name: "get_weather",
              description: "Get current weather for a city",
              parameters: {
                type: "object",
                properties: { city: { type: "string" } },
                required: ["city"],
              },
            },
          ],
        },
      },
    ]);
  });

  test("maps builtin tools and unknown builtins raise a controlled error", () => {
    const v2 = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [],
      tools: [{ name: "b", builtin: "image_generate" }],
    });
    expect(v2.tools).toEqual([{ image_generate: {} }]);

    const v2web = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [],
      tools: [{ name: "b", builtin: "web_search" }],
    });
    expect(v2web.tools).toEqual([{ web_search: {} }]);

    expect(() =>
      normalizedToGigaChatV2({
        model: "GigaChat-2-Max",
        messages: [],
        tools: [{ name: "b", builtin: "code_interpreter" }],
      }),
    ).toThrow(/unknown builtin tool "code_interpreter"/);
  });

  test("throws a controlled error on HTTP(S) image URLs (V2 cannot ingest URLs)", () => {
    expect(() =>
      normalizedToGigaChatV2({
        model: "GigaChat-2-Max",
        messages: [
          {
            role: "user",
            content: [{ type: "image", url: "https://x/y.png" }],
          },
        ],
      }),
    ).toThrow(/HTTP\(S\) image URLs are not supported by GigaChat V2/);
  });

  test("throws a controlled error when a data-URL image reaches the mapper un-uploaded", () => {
    expect(() =>
      normalizedToGigaChatV2({
        model: "GigaChat-2-Max",
        messages: [
          {
            role: "user",
            content: [{ type: "image", url: "data:image/png;base64,aGVsbG8=" }],
          },
        ],
      }),
    ).toThrow(/image data URL reached the V2 mapper un-uploaded/);
  });

  test("throws a controlled error when a tool result name cannot be resolved", () => {
    expect(() =>
      normalizedToGigaChatV2({
        model: "GigaChat-2-Max",
        messages: [
          {
            role: "tool",
            content: [{ type: "tool_result", toolCallId: "unknown-id", result: "{}" }],
          },
        ],
      }),
    ).toThrow(/without a resolvable function name/);
  });

  test("does not emit tool_config or tools when absent", () => {
    const v2 = normalizedToGigaChatV2({
      model: "GigaChat-2-Max",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    });
    expect(v2.tool_config).toBeUndefined();
    expect(v2.tools).toBeUndefined();

    // sanity: this must typecheck as a valid V2 request
    const _check: import("../../src/gigachat/v2/types").ChatCompletionV2Request = v2;
    void _check;
  });
});

// Keep a typed fixture reference to ensure fixture and mapper agree.
const _fixture: NormalizedRequest = basicChatNormalized;
void _fixture;

describe("parallel_tool_calls", () => {
  const base = {
    model: "GigaChat-3-Ultra",
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
  } as unknown as NormalizedRequest;

  test("emits model_options.parallel_tool_calls only when explicitly requested", () => {
    expect(normalizedToGigaChatV2(base).model_options?.parallel_tool_calls).toBeUndefined();
    expect(normalizedToGigaChatV2({ ...base, parallelToolCalls: true }).model_options?.parallel_tool_calls).toBe(true);
    expect(normalizedToGigaChatV2({ ...base, parallelToolCalls: false }).model_options?.parallel_tool_calls).toBe(false);
  });
});
