/** What a precompiled MCP tool input validator reads from the installation. */
export type McpToolInputValidationContext = Readonly<{
  installedSectionTypes: ReadonlyArray<string>;
}>;

export type McpToolInputValidator = (
  this: McpToolInputValidationContext,
  input: unknown,
) => boolean;

export const mcpToolInputValidators: Readonly<
  Record<string, McpToolInputValidator>
>;
