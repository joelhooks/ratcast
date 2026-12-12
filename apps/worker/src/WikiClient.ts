export const readerScript = `
const context = navigator.modelContext;
if (context?.registerTool) {
  const tools = JSON.parse(document.querySelector("script[data-tools]").dataset.tools);
  for (const {name, description, inputSchema} of tools) {
    context.registerTool({
      name, description, inputSchema,
      annotations: {readOnlyHint: true, consequentialHint: false, untrustedContentHint: true},
      async execute(input, options) {
        const response = await fetch("/api/" + encodeURIComponent(name), {
          method: "POST",
          credentials: "omit",
          headers: {"content-type": "application/json"},
          body: JSON.stringify(input ?? {}),
          signal: options?.signal
        });
        if (!response.ok) throw new Error(name + " failed (" + response.status + ")");
        return response.json();
      }
    });
  }
}
`;
