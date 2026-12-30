export class Html {
  readonly markup: string

  constructor(markup: string) {
    this.markup = markup
  }
}

type Fragment = Html | string | number | null | false | undefined | Fragment[]

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function render(fragment: Fragment): string {
  if (fragment instanceof Html) return fragment.markup
  if (Array.isArray(fragment)) return fragment.map(render).join('')
  if (fragment === null || fragment === undefined || fragment === false) return ''
  return String(fragment).replace(/[&<>"']/g, (character) => ENTITIES[character] ?? '')
}

export const html = (strings: TemplateStringsArray, ...values: Fragment[]): Html =>
  new Html(strings.reduce((markup, string, index) => markup + render(values[index - 1]) + string))
