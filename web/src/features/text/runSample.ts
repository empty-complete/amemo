/** A page with scripts for the tests, and the block a text holds it in. */
export const SAG = "<title>Прогиб каната</title>\n\n<script>document.body.append(1 + 1)</script>";
export const runBlock = (html: string) => `\`\`\`html run\n${html}\n\`\`\``;
