import { describe, expect, test } from "bun:test";
import {
  COLORS,
  issueState,
  profileLink,
  pullRequestState,
  renderIssue,
  renderPullRequest,
  summarize,
  type GithubIssue,
  type GithubPullRequest,
} from "../src/github/render.ts";

const PR: GithubPullRequest = JSON.parse(await Bun.file("test/fixtures/github/pull_request.opened.json").text()).pull_request;
const ISSUE: GithubIssue = JSON.parse(await Bun.file("test/fixtures/github/issues.opened.json").text()).issue;

describe("render", () => {
  test("summary drops HTML comments, collapses blank lines and truncates", () => {
    expect(summarize("<!-- template -->\nOlá\n\n\n\nmundo")).toBe("Olá\n\nmundo");
    expect(summarize("<!-- só o template -->")).toBe("*Sem descrição.*");
    expect(summarize(null)).toBe("*Sem descrição.*");
    const long = summarize("a".repeat(500), 100);
    expect(long).toHaveLength(100);
    expect(long.endsWith("…")).toBe(true);
  });

  test("PR state and colour", () => {
    expect(pullRequestState(PR)).toEqual({ label: "Aberta", color: COLORS.open });
    expect(pullRequestState({ ...PR, draft: true }).label).toBe("Rascunho");
    expect(pullRequestState({ ...PR, state: "closed" }).label).toBe("Fechada");
    expect(pullRequestState({ ...PR, state: "closed", merged: true }).color).toBe(COLORS.merged);
  });

  test("issue state shows the close reason", () => {
    expect(issueState(ISSUE).label).toBe("Aberta");
    expect(issueState({ ...ISSUE, state: "closed", state_reason: "completed" }).label).toBe("Fechada (concluída)");
    expect(issueState({ ...ISSUE, state: "closed", state_reason: "not_planned" }).label).toBe("Fechada (não planeada)");
  });

  test("PR embed has branch, changes, people and labels", () => {
    const embed = renderPullRequest(PR, "creative-mode/produto-x", profileLink);
    const fields = Object.fromEntries(embed.fields!.map((f) => [f.name, f.value]));
    expect(embed.url).toBe(PR.html_url);
    expect(embed.description).toBe("Acrescenta a exportação de relatórios em PDF.\n\nCloses #41");
    expect(fields).toEqual({
      Estado: "Aberta",
      Branch: "`feature/41-exportar-pdf` → `DEV`",
      Alterações: "+120 −8 · 5 ficheiros",
      "Quem fez": "[autora](https://github.com/autora)",
      "Quem fará": "[autora](https://github.com/autora)",
      "Quem revê": "[revisor](https://github.com/revisor)",
      Labels: "`enhancement`",
    });
    expect(embed.footer!.text).toBe("creative-mode/produto-x");
  });

  test("empty lists show a dash and long titles stay within Discord's limit", () => {
    const embed = renderPullRequest({ ...PR, title: "x".repeat(300), assignees: [], requested_reviewers: [], labels: [] }, "o/r", profileLink);
    expect(embed.title!.length).toBeLessThanOrEqual(256);
    expect(embed.fields!.find((f) => f.name === "Quem revê")!.value).toBe("—");
    expect(embed.fields!.some((f) => f.name === "Labels")).toBe(false);
  });

  test("issue embed", () => {
    const embed = renderIssue(ISSUE, "creative-mode/produto-x", profileLink);
    expect(embed.title).toBe("Issue #41: Exportar relatórios em PDF");
    expect(embed.fields!.map((f) => f.name)).toEqual(["Estado", "Quem abriu", "Quem fará", "Labels"]);
  });
});
