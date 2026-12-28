export const workflows = [
  { value: 'remember', label: 'Remember', argument: 'What to remember (optional)' },
  { value: 'ingest', label: 'Ingest', argument: 'Document path or obj:UUID, with optional pages' }
]

export function preparePrompt(action: string, argument: string): string {
  const value = argument.trim()
  switch (action) {
    case 'remember':
      return [
        'Use the amemo-remember skill if installed and write through amemo MCP.',
        value ? `Findings to remember: ${value}` : 'Record one to three durable findings from this conversation.',
        'Check for duplicates and give each record a source or basis. Report the atm: references.'
      ].join('\n')
    case 'ingest':
      return [
        'Use amemo-atomize and amemo-remember if installed. Read the document scope, check amemo for prior coverage and duplicates, and cite the exact source location and quote for each claim.',
        value ? `Document and scope: ${value}` : 'Find an open document task with amemo_tasks, then claim it with amemo_task_claim.',
        'Write the records through amemo MCP. Report how many records are written and what remains uncovered.'
      ].join('\n')
    default:
      throw new Error('Choose an amemo workflow.')
  }
}
