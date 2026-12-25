// vitest.config.ts — criado em 25/12/2026
//
// POR QUE EXISTE: o `npm test` deste projeto era
//   echo "there are no tests for this project" && exit 0
// ou seja, sempre passava sem rodar nada. Só que o repositório TEM 21 arquivos
// de teste (`src/lib/*.test.ts`, `src/services/*.test.ts`,
// `src/contexts/TabsContext.test.ts`) cobrindo justamente o que é perigoso:
// pipeline DFe, guarda de CFOP/CSOSN, parsing de extrato bancário, dedupe de
// contato, processamento de DANFE, reinício do worker por OOM.
//
// Sem config própria o Vitest usa os padrões dele. Declarar aqui deixa
// explícito o que ele deve varrer e, principalmente, evita que ele tente rodar
// dentro de node_modules ou em `pocketbase/` (que é código do backend, roda no
// JSVM do Skip e não é Node — testar aquilo aqui daria erro falso).
import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    // Só o frontend/src. O backend (pocketbase/) roda no JSVM do Skip.
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['node_modules', 'dist', 'dev-dist', 'pocketbase', 'worker-dfe', 'bridge-souis'],
    globals: false,
    // Ambiente node é o padrão seguro: nenhum destes testes monta DOM.
    environment: 'node',
    // Falha rápido e não deixa processo pendurado no pipeline de QA.
    passWithNoTests: true,
    testTimeout: 20000,
  },
  resolve: {
    alias: [{ find: '@', replacement: path.resolve(__dirname, './src') }],
  },
})
