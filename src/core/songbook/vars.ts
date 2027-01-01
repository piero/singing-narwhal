// Placeholders in the text of pages and Markdown pages: {{title}} (the title of the
// songbook they are printed in), {{year}} and {{date}}.

export interface PageVars {
  title: string;
  date?: Date;
}

/** Replace the placeholders ({{title}}, {{year}}, {{date}}) in a page's text. */
export function fillVars(text: string, vars: PageVars): string {
  const d = vars.date ?? new Date();
  return text
    .replace(/\{\{\s*title\s*\}\}/g, vars.title)
    .replace(/\{\{\s*year\s*\}\}/g, String(d.getFullYear()))
    .replace(/\{\{\s*date\s*\}\}/g, d.toLocaleDateString());
}
