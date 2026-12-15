import { peg$parse as parseLine } from './shdl_test_line_parser.js'

export function compileTest(lines) {
   const repeats = []
   const program = lines.map((line, index) => {
      if (!line.trim()) return { cmd: 'comment' }
      if (/^\s*repeat\s*(?:\/\/.*)?$/.test(line)) {
         repeats.push(index)
         return { cmd: 'repeat' }
      }
      try {
         // Reuse the check grammar for the condition, including inline comments.
         if (/^\s*until\b/.test(line)) {
            const condition = parseLine(line.replace(/^\s*until\b/, 'check'))
            if (!repeats.length) return { error: 'until sans repeat' }
            return { ...condition, cmd: 'until', target: repeats.pop() + 1 }
         }
         return parseLine(line)
      } catch {
         return { error: '*** erreur de syntaxe ***' }
      }
   })
   for (const index of repeats) program[index] = { error: 'repeat sans until' }
   return program
}

export function stepProgram(program, line, equipotentials, values) {
   const command = program[line]
   const next = line + 1
   if (!command || command.cmd === 'comment' || command.cmd === 'repeat') return { next }
   if (command.error) return command

   const { cmd, signal, value } = command
   const vector = signal.type === 'vector'
   const width = vector ? signal.start - signal.stop + 1 : 1
   if (width !== value.length) return { error: "Erreur d'arité" }

   let matches = true
   for (let i = 0; i < width; i++) {
      const name = vector ? `${signal.name}[${signal.start - i}]` : signal.name
      const index = equipotentials['__' + name]
      if (index === undefined) return { error: `Nom de signal inconnu : ${name}` }
      const bit = value[i] === '0' ? false : value[i] === '1' ? true : null
      if (cmd === 'set') {
         values[index] = bit
      } else if (values[index] !== bit) {
         if (cmd === 'check') return { error: `Attendu ${name} = ${value[i]}` }
         matches = false
      }
   }
   return { next: matches ? next : command.target }
}
