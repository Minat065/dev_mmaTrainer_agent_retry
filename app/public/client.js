const page = document.documentElement
const canNotify = 'Notification' in window
let leaving = false

const changed = (control) => {
  if (control.type === 'hidden') return false
  if (control.type === 'radio' || control.type === 'checkbox') return control.checked !== control.defaultChecked
  if (control instanceof HTMLSelectElement) return [...control.options].some((option) => option.selected !== option.defaultSelected)
  return 'defaultValue' in control && control.value !== control.defaultValue
}

const hasUnsavedInput = () =>
  'unsaved' in page.dataset || [...document.forms].some((form) => [...form.elements].some(changed))

const refresh = () => {
  if (leaving) return
  if (hasUnsavedInput()) {
    document.querySelector('.stale').hidden = false
    return
  }
  leaving = true
  if (location.pathname + location.search === page.dataset.path) location.reload()
  else location.replace(page.dataset.path)
}

const notify = (text) => {
  if (!canNotify || Notification.permission !== 'granted') return
  try {
    new Notification(text, { tag: text })
  } catch {
    return
  }
}

if (page.dataset.revision) {
  new EventSource('/events').addEventListener('message', ({ data }) => {
    const { revision, notice } = JSON.parse(data)
    if (notice) notify(notice)
    if (revision !== page.dataset.revision) refresh()
  })
}

addEventListener('submit', () => {
  leaving = true
})

addEventListener('pageshow', ({ persisted }) => {
  if (persisted) location.reload()
})

const button = document.getElementById('notify')
if (button) {
  const state = document.getElementById('notify-state')
  const show = () => {
    const permission = canNotify ? Notification.permission : 'unsupported'
    button.hidden = permission !== 'default'
    state.textContent = {
      granted: 'この端末で通知を受け取ります。',
      denied: '通知はブラウザの設定で止められています。',
      unsupported: 'このブラウザは通知に対応していません。',
      default: '',
    }[permission]
  }
  button.addEventListener('click', () => Notification.requestPermission().then(show))
  show()
}
