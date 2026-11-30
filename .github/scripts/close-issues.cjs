// Fecha as issues de um PR integrado em DEV.
//
// O GitHub só fecha issues com "Closes #n" quando o PR é integrado na branch por defeito (PRD).
// Como o trabalho entra por DEV, este script faz esse papel: quando um PR é integrado em DEV,
// fecha as issues da descrição com Closes/Fixes/Resolves. "Refs #n" não fecha nada.

const { closingRefs } = require('./pr-check.cjs');

/** Números das issues a fechar (vazio se o PR não foi integrado em DEV). */
function issuesToClose({ pr, ownRepo, devBranch }) {
  if (!pr || !pr.merged || pr.base?.ref !== devBranch) return [];
  return [...new Set(closingRefs(pr.body, ownRepo))];
}

module.exports = async ({ github, context, core }) => {
  const pr = context.payload.pull_request;
  const { owner, repo } = context.repo;
  const devBranch = process.env.DEV_BRANCH;
  const numbers = issuesToClose({ pr, ownRepo: `${owner}/${repo}`, devBranch });
  if (numbers.length === 0) {
    core.info('Nenhuma issue para fechar.');
    return;
  }

  for (const issue_number of numbers) {
    try {
      const { data: issue } = await github.rest.issues.get({ owner, repo, issue_number });
      if (issue.pull_request) {
        core.info(`#${issue_number} é um PR: ignorado.`);
        continue;
      }
      if (issue.state === 'closed') {
        core.info(`#${issue_number} já está fechada.`);
        continue;
      }
      await github.rest.issues.createComment({
        owner, repo, issue_number,
        body: `Concluída no #${pr.number}, integrado em \`${devBranch}\`.`,
      });
      await github.rest.issues.update({ owner, repo, issue_number, state: 'closed', state_reason: 'completed' });
      core.info(`#${issue_number} fechada.`);
    } catch (e) {
      core.warning(`Não consegui fechar a issue #${issue_number}: ${e.message}`);
    }
  }
};
module.exports.issuesToClose = issuesToClose;
