import { watch } from 'vue'

const CLIPBOARD_TYPE = 'application/x-shdl-editor-session'
const SESSION_TOKEN_KEY = 'shdl-editor-clipboard-token'

function sessionToken() {
   let token = sessionStorage.getItem(SESSION_TOKEN_KEY)
   if (!token) {
      token = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`
      sessionStorage.setItem(SESSION_TOKEN_KEY, token)
   }
   return token
}

export function installSessionClipboardSource(container, getSelectedText) {
   const token = sessionToken()
   function onCopy(event) {
      const selectedText = getSelectedText()
      if (!selectedText || !event.clipboardData) return

      event.preventDefault()
      event.clipboardData.setData('text/plain', selectedText)
      event.clipboardData.setData(CLIPBOARD_TYPE, token)
   }

   container.addEventListener('copy', onCopy, true)
   return () => container.removeEventListener('copy', onCopy, true)
}

export function installSessionClipboardGuard(editor, isTeacher) {
   const container = editor.container
   const token = sessionToken()
   const removeCopySource = installSessionClipboardSource(container, () => editor.getSelectedText())

   // Ace handles incoming drops separately from dragging its own selection.
   const stopWatchingRole = watch(isTeacher, allowed => {
      editor.setOption('dragEnabled', Boolean(allowed))
   }, { immediate: true })

   const dragEvents = ['dragstart', 'dragenter', 'dragover', 'drop']
   function onDrag(event) {
      if (isTeacher()) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.type === 'dragover' && event.dataTransfer) {
         event.dataTransfer.dropEffect = 'none'
      }
   }

   function onCut(event) {
      const selectedText = editor.getSelectedText()
      if (!selectedText || !event.clipboardData) return

      event.preventDefault()
      event.clipboardData.setData('text/plain', selectedText)
      event.clipboardData.setData(CLIPBOARD_TYPE, token)
      editor.insert('')
   }

   function onPaste(event) {
      if (isTeacher()) return

      if (!event.clipboardData || event.clipboardData.getData(CLIPBOARD_TYPE) !== token) {
         event.preventDefault()
         event.stopImmediatePropagation()
      }
   }

   for (const type of dragEvents) container.addEventListener(type, onDrag, { capture: true })
   container.addEventListener('cut', onCut, true)
   container.addEventListener('paste', onPaste, true)

   return () => {
      stopWatchingRole()
      for (const type of dragEvents) container.removeEventListener(type, onDrag, { capture: true })
      removeCopySource()
      container.removeEventListener('cut', onCut, true)
      container.removeEventListener('paste', onPaste, true)
   }
}
