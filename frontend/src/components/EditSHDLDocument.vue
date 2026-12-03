<template>
   <!-- makes the layout a vertical stack filling the full height -->
   <v-card class="d-flex flex-column fill-height">

      <!-- Toolbar (does not grow) -->
      <div v-if="currentDocument?.type === 'shdl'"
            class="d-flex align-center"
            :style="{ backgroundColor: message.inError ? '#E15241' : '#67AD5B' }"
            style="color: white; height: 48px; padding: 10px;">
         <h5>{{ message.text }}</h5>
         <v-btn class="ml-auto" density="compact" icon="mdi-magnify"
                variant="text" color="white"
                title="Rechercher (Ctrl+F)" @click="openFind"></v-btn>
         <v-btn density="compact" icon="mdi-find-replace"
                variant="text" color="white" :disabled="props.readonly"
                title="Rechercher et remplacer (Ctrl+H)" @click="openReplace"></v-btn>
         <v-btn density="compact" icon="mdi-format-indent-increase"
                variant="text" color="white" :disabled="props.readonly"
                title="Formater" @click="formatSHDL"></v-btn>
      </div>

      <!-- Fills remaining vertical space -->
      <div class="d-flex flex-column flex-grow-1 overflow-auto">
         <div ref="editorContainer" class="fill-height" v-if="currentDocument" style="height: 100%; width: 100%;"></div>
      </div>
   </v-card>
</template>

<script setup>
import { ref, watch, onUnmounted, onBeforeUnmount, onMounted, nextTick } from 'vue'
import { useObservable } from '@vueuse/rxjs'
import { useDebounceFn } from '@vueuse/core'

import ace from 'ace-builds'
import 'ace-builds/src-noconflict/theme-chrome'
import 'ace-builds/src-noconflict/ext-searchbox'
import '/src/lib/shdl/shdlAceMode.js'

import router from '/src/router'

import useExpressXClient from '/src/use/useExpressXClient';

import { useUserDocument } from '/src/use/useUserDocument'
import { useAuthentication } from '/src/use/useAuthentication'
import { useUserDocumentEvent } from '/src/use/useUserDocumentEvent'
import { useBusinessObservables } from '/src/use/useBusinessObservables'
import { checkModuleMap } from '/src/lib/shdl/shdlAnalyzer'
import { useSHDLModule } from '/src/use/useSHDLModule'
import { installSessionClipboardGuard } from '/src/lib/sessionClipboardGuard'

import { Mutex } from "/src/lib/utilities"

const { app } = useExpressXClient();
const { extendExpiration } = useAuthentication(app)
const { getObservable: userDocuments$, update: updateUserDocument } = useUserDocument(app)
const { create: createUserDocumentEvent, update: updateUserDocumentEvent } = useUserDocumentEvent(app)
const { shdlDocumentParsing$, isTeacher$ } = useBusinessObservables(app)

const { addOrUpdateModule } = useSHDLModule()


const props = defineProps({
   signedinUid: String,
   user_uid: String,
   document_uid: String,
   readonly: Boolean,
})

const isTeacher = useObservable(isTeacher$(props.signedinUid))

// THANK YOU CLAUDE

const editorContainer = ref(null)
let editor = null
let isUpdatingFromSubscription = false
let hasPendingLocalEdit = false
let removeClipboardGuard = null

function normalizedEditorText(text) {
   return (text ?? '').replace(/\t/g, '   ')
}

function setEditorText(text, { preserveCursor = false } = {}) {
   if (!editor) return

   const cursorPos = editor.getCursorPosition()
   const scrollTop = editor.session.getScrollTop()
   const scrollLeft = editor.session.getScrollLeft()

   isUpdatingFromSubscription = true
   try {
      editor.setValue(normalizedEditorText(text), -1)
      if (preserveCursor) {
         editor.moveCursorToPosition(cursorPos)
         editor.session.setScrollTop(scrollTop)
         editor.session.setScrollLeft(scrollLeft)
      }
   } finally {
      isUpdatingFromSubscription = false
   }
}

function initializeEditor() {
   if (!editor && editorContainer.value) {
      editor = ace.edit(editorContainer.value)
      editor.setTheme('ace/theme/chrome')
      editor.session.setMode('ace/mode/shdl')
      editor.setOptions({
         fontSize: 14,
         tabSize: 3,
         useSoftTabs: true,
      })
      editor.setReadOnly(props.readonly)
      removeClipboardGuard = installSessionClipboardGuard(editor, () => isTeacher.value)

      // Listen for changes from user typing
      editor.session.on('change', () => {
         if (!isUpdatingFromSubscription) {
            const text = editor.getValue()
            if (currentDocument.value) {
               hasPendingLocalEdit = true
               currentDocument.value.text = text
               if (app.isConnected) extendExpiration().catch(err => {
                  console.warn('Could not renew workshop session:', err)
               })
               onTextChangeDebounced(text)
            }
         }
      })
   }
}

function openFind() {
   editor?.execCommand('find')
}

function openReplace() {
   if (!props.readonly) editor?.execCommand('replace')
}

onBeforeUnmount(() => {
   removeClipboardGuard?.()
   removeClipboardGuard = null
   if (editor) {
      editor.destroy()
      editor = null
   }
})

const message = ref({})

let subscription
let subscription2
let analysisInput
let failedDependency

const currentDocument = ref()

let updateUid

const mutex = new Mutex()
let documents = []

async function displayDocument(doc) {
   if (doc?.type === 'shdl') {
      analyzeSHDLDocument(doc)
   } else {
      subscription2?.unsubscribe()
      analysisInput = undefined
      failedDependency = undefined
   }
   if (!doc) return
   // handle document content change
   const isNewDocument = !currentDocument.value || currentDocument.value.uid !== doc.uid
   const docText = normalizedEditorText(doc.text)

   if (isNewDocument) {
      // New document - update everything including editor content
      currentDocument.value = doc
      hasPendingLocalEdit = false

      // Wait for DOM to update, then initialize editor if needed
      await nextTick()
      initializeEditor()

      if (editor && doc.text !== undefined) {
         setEditorText(doc.text)
      }
   } else {
      // Same document - only update if text actually changed from external source
      if (editor && editor.getValue() === docText) {
         hasPendingLocalEdit = false
         currentDocument.value = { ...currentDocument.value, ...doc, text: docText }
      } else if (hasPendingLocalEdit) {
         currentDocument.value = { ...currentDocument.value, ...doc, text: editor?.getValue() ?? currentDocument.value.text }
      } else if (currentDocument.value.text !== docText) {
         // External change (from another user or server)
         currentDocument.value = { ...doc, text: docText }
         if (editor) {
            // use a mutex because of the possible race conditions between multiple updates
            await mutex.acquire()
            try {
               setEditorText(doc.text, { preserveCursor: true })
            } finally {
               mutex.release()
            }
         }
      } else {
         // Text is same, just update metadata
         currentDocument.value = { ...currentDocument.value, ...doc }
      }
   }
}

subscription = userDocuments$({ user_uid: props.user_uid }).subscribe(rows => {
   documents = rows
   displayDocument(documents.find(document => document.uid === props.document_uid))
})

watch(() => props.document_uid, uid => {
   displayDocument(documents.find(document => document.uid === uid))
}, { immediate: true })

onUnmounted(() => {
   subscription && subscription.unsubscribe()
   subscription2 && subscription2.unsubscribe()
})

async function onTextChange(text) {
   // save document
   await updateUserDocument(props.document_uid, {
      text,
      update_count: currentDocument.value.update_count + 1,
   })
   hasPendingLocalEdit = editor ? editor.getValue() !== text : false
   // create or update document event
   if (updateUid) {
      await updateUserDocumentEvent(updateUid, {
         end: new Date(),
      })
   } else {
      const updateEvent = await createUserDocumentEvent({
         document_uid: props.document_uid,
         type: 'update',
         start: new Date(),
         end: new Date(),
      })
      updateUid = updateEvent.uid
   }
}
const onTextChangeDebounced = useDebounceFn(onTextChange, 500);

function formatSHDL() {
   if (!editor) return
   const lines = editor.getValue().split('\n')
   let depth = 0
   const formatted = lines.map(line => {
      const trimmed = line.trim()
      if (!trimmed) return ''
      if (/^end\s+module\b/.test(trimmed)) depth--
      const result = '   '.repeat(depth) + trimmed
      if (/^module\b/.test(trimmed)) depth++
      return result
   })
   const newText = formatted.join('\n')
   editor.setValue(newText, -1)
   onTextChangeDebounced(newText)
}

// analyze SHDL module and extract its equipotentials
function analyzeSHDLDocument(doc) {
   if (analysisInput?.uid === doc.uid && analysisInput.name === doc.name) {
      // The active stream already watches the root and its dependencies.
      if (!subscription2.closed) return
      // Retry a failed stream only when the root or the failing dependency changes.
      const dependency = documents.find(candidate =>
         candidate.type === 'shdl' && candidate.name === failedDependency.name)
      if (analysisInput.text === doc.text &&
          failedDependency.uid === dependency?.uid &&
          failedDependency.text === dependency?.text) return
   }

   if (subscription2) subscription2.unsubscribe()
   analysisInput = { uid: doc.uid, name: doc.name, text: doc.text }
   failedDependency = undefined
   // observe SHDL module and its submodules recursively from `doc` root and return an unordered list of module structures
   subscription2 = shdlDocumentParsing$(props.user_uid, doc.name).subscribe({
      next: async (syntaxStructureList) => {
         console.log('next edit', syntaxStructureList)
         // transform the list of syntaxic structures into a map of modules
         const moduleMap = syntaxStructureList.reduce((accu, syntaxStructure) => {
            const moduleName = syntaxStructure.name
            const module = {
               name: moduleName,
               document_uid: syntaxStructure.document_uid,
               document_name: syntaxStructure.document_name,
               structure: syntaxStructure,
               equipotentials: [],
               submoduleNames: syntaxStructure.instances.filter(instance => instance.type === 'module_instance').map(instance => instance.name),
            }
            accu[moduleName] = module
            return accu
         }, {})

         // analyze the map of modules
         // return the main error and an ordered list of modules, leaves first and root last
         const { err, moduleList } = await checkModuleMap(moduleMap)
         console.log('err', err)
         console.log('moduleList', moduleList)

         // save modules in Indexedb (no need to await)
         for (const module of moduleList) {
            addOrUpdateModule(module)
         }
         // for valid modules, rename document if it's not module's name
         for (const module of moduleList) {
            if (!module.is_valid) continue
            if (module.name === module.document_name) continue
            await updateUserDocument(module.document_uid, { name: module.name })
         }
         
         const rootModule = moduleList.at(-1)

         if (err) {
            // display error
            displayErrorMessageSHDL(err, rootModule.name)
         } else {
            // display success
            displayOKMessageSHDL(rootModule)
         }
      },

      error: err => {
         const dependency = documents.find(candidate =>
            candidate.type === 'shdl' && candidate.name === err.moduleName)
         failedDependency = { name: err.moduleName, uid: dependency?.uid, text: dependency?.text }
         analysisInput.text = documents.find(candidate => candidate.uid === analysisInput.uid)?.text
         console.log('err22', err)
         console.log('loc', err.getModuleName)
         displayErrorMessageSHDL(err, doc.name)
         addOrUpdateModule({
            document_uid: err.documentUID,
            is_valid: false,
         })
      },
   })
}

function displayOKMessageSHDL(rootModule) {
   message.value = { inError: false, text: `Module OK, ${rootModule?.equipotentials?.length} équipotentielles` }
}

function displayErrorMessageSHDL(err, currentModuleName) {
   const locationStr = err.location ? `L ${err.location.start.line}, col ${err.location.start.column}` : null
   if (currentModuleName === err.moduleName) {
      if (locationStr) {
         message.value = { inError: true, text: `${locationStr} : ${err.message}` }
      } else {
         message.value = { inError: true, text: err.message }
      }
   } else {
      if (locationStr) {
         message.value = { inError: true, text: `Module ${err.moduleName}, ${locationStr} : ${err.message}` }
      } else {
         message.value = { inError: true, text: `Module ${err.moduleName}: ${err.message}` }
      }
   }
}
</script>

<style>
/* Ace injects spans globally — no scoping possible */
.ace_shdl.ace_opcode {
   color: #c0392b;
   font-weight: bold;
}
.ace_shdl.ace_module {
   color: #1565c0;
   font-weight: bold;
}
.ace_shdl.ace_vector {
   color: #00695c;
   font-weight: bold;
}
</style>
