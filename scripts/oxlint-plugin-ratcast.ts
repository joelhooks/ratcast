import { definePlugin, defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const domainSource = "/packages/domain/src/";

const allowedPackage = /^(?:effect|@alchemy\.run\/domain)(?:\/.*)?$/u;

const isRelative = (source: string) =>
  source.startsWith("./") || source.startsWith("../");

export const domainImportAllowed = (filename: string, source: string) => {
  if (allowedPackage.test(source)) {
    return true;
  }

  if (!isRelative(source)) {
    return false;
  }

  const root = filename.slice(
    0,
    filename.indexOf(domainSource) + domainSource.length
  );

  return new URL(source, `file://${filename}`).pathname.startsWith(root);
};

export const domainImports = defineRule({
  create(context) {
    if (!context.filename.includes(domainSource)) {
      return {};
    }

    const check = (node: ESTree.Node, source: ESTree.StringLiteral | null) => {
      if (
        source !== null &&
        !domainImportAllowed(context.filename, source.value)
      ) {
        context.report({
          data: { source: source.value },
          messageId: "outsideDomain",
          node,
        });
      }
    };

    return {
      ExportAllDeclaration(node) {
        check(node, node.source);
      },
      ExportNamedDeclaration(node) {
        check(node, node.source);
      },
      ImportDeclaration(node) {
        check(node, node.source);
      },
      ImportExpression(node) {
        context.report({ messageId: "dynamicImport", node });
      },
    };
  },
  meta: {
    docs: {
      description:
        "packages/domain imports only effect, @alchemy.run/domain and its own files.",
    },
    messages: {
      outsideDomain:
        "packages/domain cannot import {{source}}. The model must stay portable and decide nothing through an adapter. Fix: move the dependency to apps/worker and reach it through an ExternalSystem.",
      dynamicImport:
        "packages/domain cannot import at run time. A dynamic import hides a dependency from this boundary check. Fix: use a static import of effect, @alchemy.run/domain or a domain file.",
    },
    type: "problem",
  },
});

export default definePlugin({
  meta: { name: "ratcast" },
  rules: { "domain-imports": domainImports },
});
