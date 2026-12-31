import {
  CompareVerdict,
  CompareVerdictSchema,
  Discovery,
  InventoryDiff,
  PageCompare,
  TestPlan,
  TestPlanSchema,
} from "../types.js";

export interface OpenAiCompatOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  fetchFn?: typeof fetch;
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

async function callChatCompletion(
  systemPrompt: string,
  userPrompt: string,
  opts: OpenAiCompatOptions,
): Promise<string> {
  const baseUrl = (opts.baseUrl ?? "https://api.x.ai/v1").replace(/\/+$/, "");
  const model = opts.model ?? "grok-4.7";
  const fetchImpl = opts.fetchFn ?? fetch;

  const response = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`AI API error (${response.status} ${response.statusText}): ${body.slice(0, 400)}`);
  }

  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = json.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("AI API returned an empty response.");
  }
  return content;
}

export async function generateTestPlanWithGrok(
  discovery: Discovery,
  instruction: string,
  opts: OpenAiCompatOptions,
): Promise<TestPlan> {
  const model = opts.model ?? "grok-4.7";
  const isXai = (opts.baseUrl ?? "https://api.x.ai/v1").includes("api.x.ai");
  const providerName = isXai ? "Grok" : "OpenAI-Compatible";

  const compactDiscovery = {
    typo3Version: discovery.typo3Version,
    majorVersion: discovery.majorVersion,
    rootPageId: discovery.sites[0]?.rootPageId ?? 0,
    contentElements: discovery.contentElements.map((c) => ({
      ctype: c.ctype,
      label: c.label,
      group: c.group,
      isCustom: c.isCustom,
      hasFlexForm: c.hasFlexForm,
      fields: c.fields.slice(0, 12).map((f) => ({
        name: f.name,
        type: f.type,
        required: f.required,
        eval: f.eval,
        min: f.min,
        max: f.max,
        enableRichtext: f.enableRichtext,
        items: f.items.slice(0, 6),
      })),
    })),
    plugins: discovery.plugins.map((p) => ({
      identifier: p.identifier,
      registrationType: p.registrationType,
      ctype: p.ctype,
      listType: p.listType,
      label: p.label,
      flexFormFields: p.flexFormFields.slice(0, 12).map((f) => ({
        sheet: f.sheet,
        name: f.name,
        type: f.type,
        required: f.required,
        items: f.items.slice(0, 6),
      })),
    })),
  };

  const systemPrompt = `You are a senior TYPO3 QA engineer. Given a TYPO3 project discovery JSON and a natural-language instruction, return a valid JSON test plan matching this exact shape:
{
  "schemaVersion": "1.0",
  "generatedAt": "<ISO timestamp>",
  "instruction": "<instruction>",
  "aiProvider": "${providerName}",
  "aiModel": "${model}",
  "typo3Version": "<version>",
  "majorVersion": <number>,
  "rootPageId": <number>,
  "testCases": [
    {
      "id": "tc-001",
      "name": "<short descriptive name>",
      "category": "positive" | "negative" | "edge" | "plugin" | "lifecycle",
      "targetType": "content_element" | "plugin",
      "ctype": "<valid ctype from discovery>",
      "listType": null,
      "wizardGroup": "<group>",
      "description": "<what this tests>",
      "fields": { "header": "...", "bodytext": "..." },
      "flexFormFields": {},
      "actions": ["create", "verify_frontend"],
      "expectSaveSuccess": true,
      "expectedFrontendText": ["<text expected on FE>"]
    }
  ]
}
Keep test cases focused, practical (3 to 12 cases), using only CTypes/plugins present in the discovery JSON. Include positive, negative/edge, and lifecycle cases where appropriate. Return ONLY JSON.`;

  const userPrompt = `Instruction: ${instruction}\n\nDiscovery:\n${JSON.stringify(compactDiscovery)}`;
  const raw = await callChatCompletion(systemPrompt, userPrompt, opts);
  const parsed = extractJsonObject(raw) as Record<string, unknown>;

  return TestPlanSchema.parse({
    ...parsed,
    schemaVersion: "1.0",
    generatedAt: (parsed.generatedAt as string) ?? new Date().toISOString(),
    instruction,
    aiProvider: providerName,
    aiModel: model,
    typo3Version: discovery.typo3Version,
    majorVersion: discovery.majorVersion,
    rootPageId: discovery.sites[0]?.rootPageId ?? 0,
  });
}

export async function classifyCompareWithGrok(
  input: {
    baselineVersion: string;
    candidateVersion: string;
    changelogNotes: string[];
    inventoryDiff?: InventoryDiff;
    pages: PageCompare[];
  },
  opts: OpenAiCompatOptions,
): Promise<CompareVerdict> {
  const systemPrompt = `You are a senior TYPO3 upgrade QA engineer. Analyze the baseline vs candidate comparison data and return ONLY a valid JSON verdict:
{
  "verdict": "matches" | "matches with minor differences" | "regressions found",
  "parityScore": <0..100 integer>,
  "summary": "<concise conclusion on whether candidate works like baseline>",
  "fixList": [
    {
      "priority": "P0" | "P1" | "P2",
      "area": "<slug or inventory area>",
      "classification": "expected" | "cosmetic" | "regression",
      "description": "<what changed>",
      "likelyCause": "<likely TYPO3 or extension cause>",
      "suggestedFix": "<actionable fix>"
    }
  ]
}`;

  const compactPages = input.pages.map((p) => ({
    slug: p.slug,
    baselineStatus: p.baselineStatus,
    candidateStatus: p.candidateStatus,
    pixelDiffRatio: p.pixelDiffRatio,
    textSimilarity: p.textSimilarity,
    addedLines: p.addedLines.slice(0, 8),
    removedLines: p.removedLines.slice(0, 8),
    newConsoleErrors: p.candidateConsoleErrors.filter((e) => !p.baselineConsoleErrors.includes(e)),
    newFailedRequests: p.candidateFailedRequests.filter((e) => !p.baselineFailedRequests.includes(e)),
    heuristicClassification: p.classification,
  }));

  const userPrompt = JSON.stringify({
    baselineVersion: input.baselineVersion,
    candidateVersion: input.candidateVersion,
    changelogNotes: input.changelogNotes,
    inventoryDiff: input.inventoryDiff,
    pages: compactPages,
  });

  const raw = await callChatCompletion(systemPrompt, userPrompt, opts);
  const parsed = extractJsonObject(raw);
  return CompareVerdictSchema.parse(parsed);
}
