/**
 * drive-extension の ESLint（flat 形式）。npm run lint が src・test・scripts に当てる。
 * ルートの eslint.config.mjs（VS Code 拡張の src 用）とは別。ルートの npm run lint（eslint src）はここを読まない。
 *
 * 安全のための決まり（ストアの審査と、他の人の記録＝外から来た文字を扱うため）:
 *   - eval・new Function・文字列の setTimeout を使わない（MV3 の CSP でも止まるが、書いた時点で止める）
 *   - innerHTML・outerHTML・insertAdjacentHTML・document.write を使わない（ファイル名や人の名前を HTML として解釈させない）
 */
import tseslint from 'typescript-eslint';

export default [
    { ignores: ['dist/**', 'dist-e2e/**', '.test-out/**', '.e2e-tmp/**', 'node_modules/**'] },
    ...tseslint.configs.recommended.map((c) => ({ ...c, files: ['**/*.ts'] })),
    {
        files: ['**/*.ts', '**/*.mjs'],
        languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
        rules: {
            curly: 'warn',
            eqeqeq: 'error',
            'no-throw-literal': 'error',
            semi: 'warn',
            'no-eval': 'error',
            'no-implied-eval': 'error',
            'no-new-func': 'error',
            'no-restricted-syntax': ['error',
                { selector: "AssignmentExpression[left.property.name=/^(innerHTML|outerHTML)$/]", message: 'innerHTML / outerHTML は使わない（ui/dom.ts の h() を使う）' },
                { selector: "CallExpression[callee.property.name='insertAdjacentHTML']", message: 'HTML の文字列を差し込まない' },
                { selector: "CallExpression[callee.object.name='document'][callee.property.name=/^(write|writeln)$/]", message: 'document.write を使わない' },
            ],
        },
    },
    {
        files: ['**/*.ts'],
        rules: {
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
            '@typescript-eslint/no-non-null-assertion': 'off',
        },
    },
];
