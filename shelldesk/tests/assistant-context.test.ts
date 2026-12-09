import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAssistantPrompt, describeAssistantContext, redactSensitiveText } from "../src/core/assistant-context.ts";

test("assistant context contains only explicitly selected sources", () => {
  const result = buildAssistantPrompt({
    question: "Explain this page",
    includePdf: true,
    includeTerminal: false,
    pdf: { name: "Guide.pdf", visiblePages: [2], totalPages: 5, text: "Visible text", hasText: true },
    terminal: { target: "Docker · demo", output: "private terminal output" },
  });

  assert.match(result.systemPrompt, /ShellDesk assistant/);
  assert.match(result.userMessage, /pages="1,2,3"/);
  assert.match(result.userMessage, /Visible text/);
  assert.doesNotMatch(result.userMessage, /private terminal output/);
  assert.deepEqual(result.sources, ["PDF: Guide.pdf, pages 1, 2, 3 (visible pages plus adjacent-page margin)"]);
});

test("assistant uses the configured system prompt", () => {
  const result = buildAssistantPrompt({
    question: "Explain this page",
    includePdf: false,
    includeTerminal: false,
    systemPrompt: "Answer only in Italian.",
  });

  assert.equal(result.systemPrompt, "Answer only in Italian.");
});

test("assistant context reports a scan and does not pretend it has readable text", () => {
  const result = buildAssistantPrompt({
    question: "Summarize this",
    includePdf: true,
    includeTerminal: false,
    pdf: { name: "Scan.pdf", visiblePages: [1], totalPages: 1, text: "", hasText: false },
  });

  assert.equal(result.sources.length, 0);
  assert.match(result.notices[0] ?? "", /no extractable text/);
  assert.doesNotMatch(result.userMessage, /active_pdf/);
});

test("assistant context bounds PDF text and strips common secrets from all sent text", () => {
  const privateKey = "-----BEGIN PRIVATE KEY-----\nsecret bytes\n-----END PRIVATE KEY-----";
  const secret = 'API_TOKEN="tok_sample"';
  const result = buildAssistantPrompt({
    question: `Use ${secret}`,
    includePdf: true,
    includeTerminal: true,
    pdf: { name: "Notes.pdf", visiblePages: [1], totalPages: 1, text: `${privateKey}\n${"x".repeat(18_100)}`, hasText: true },
    terminal: { target: "SSH · example", output: `password=hunter2\n${privateKey}` },
  });

  assert.doesNotMatch(result.userMessage, /tok_sample|hunter2|secret bytes/);
  assert.ok(result.userMessage.length < 19_000);
  assert.ok(result.notices.some((notice) => /18,000/.test(notice)));
  assert.ok(result.notices.some((notice) => /redacted/.test(notice)));
});

test("redactSensitiveText handles JSON values and authorization headers", () => {
  const redacted = redactSensitiveText('{"password":"secret","Authorization":"Bearer abcdef"}');
  assert.doesNotMatch(redacted, /secret|abcdef/);
  assert.match(redacted, /REDACTED/);
});

const pdfFixture = { name: "Guide.pdf", visiblePages: [2], totalPages: 5, text: "Visible text", hasText: true };
const terminalFixture = { target: "Docker · demo", output: "token=abc123 ls" };

test("describeAssistantContext reports nothing when no source is included", () => {
  const described = describeAssistantContext({ includePdf: false, includeTerminal: false, pdf: pdfFixture, terminal: terminalFixture });
  assert.deepEqual(described, { sources: [], notices: [] });
});

test("describeAssistantContext lists the PDF only", () => {
  const described = describeAssistantContext({ includePdf: true, includeTerminal: false, pdf: pdfFixture, terminal: terminalFixture });
  assert.deepEqual(described.sources, ["PDF: Guide.pdf, pages 1, 2, 3 (visible pages plus adjacent-page margin)"]);
  assert.deepEqual(described.notices, []);
});

test("describeAssistantContext flags terminal output as untrusted and redacted", () => {
  const described = describeAssistantContext({ includePdf: false, includeTerminal: true, pdf: pdfFixture, terminal: terminalFixture });
  assert.deepEqual(described.sources, ["Terminal output: Docker · demo"]);
  assert.match(described.notices.join("\n"), /untrusted/);
  assert.match(described.notices.join("\n"), /redacted/);
});

test("describeAssistantContext excludes empty terminal output", () => {
  const described = describeAssistantContext({ includePdf: false, includeTerminal: true, terminal: { target: "x", output: "  " } });
  assert.deepEqual(described, { sources: [], notices: [] });
});

test("buildAssistantPrompt sources and notices match describeAssistantContext", () => {
  const cases = [
    { includePdf: false, includeTerminal: false },
    { includePdf: true, includeTerminal: false },
    { includePdf: true, includeTerminal: true },
    { includePdf: false, includeTerminal: true },
  ];
  for (const toggles of cases) {
    const input = { ...toggles, pdf: pdfFixture, terminal: terminalFixture };
    const built = buildAssistantPrompt({ question: "q", ...input });
    assert.deepEqual({ sources: built.sources, notices: built.notices }, describeAssistantContext(input));
  }
  const scan = { includePdf: true, includeTerminal: false, pdf: { ...pdfFixture, text: "", hasText: false } };
  const built = buildAssistantPrompt({ question: "q", ...scan });
  assert.deepEqual({ sources: built.sources, notices: built.notices }, describeAssistantContext(scan));
  assert.equal(built.notices.length, 1);
});
