const VARIABLE = /^\s+([A-Z][A-Z0-9_]+):/

export const composeServiceVariables = (source: string): Map<string, Set<string>> => {
  const anchors = new Map<string, Set<string>>()
  const services = new Map<string, Set<string>>()
  let current: Set<string> | null = null
  let inServices = false

  for (const line of source.split('\n')) {
    const topLevel = /^([a-z][\w-]*):(?:\s+&([\w-]+))?\s*$/.exec(line)
    if (topLevel) {
      inServices = topLevel[1] === 'services'
      current = null
      if (topLevel[2]) {
        current = new Set()
        anchors.set(topLevel[2], current)
      }
      continue
    }
    const service = inServices ? /^ {2}([a-z][\w-]*):\s*$/.exec(line) : null
    if (service?.[1]) {
      current = new Set()
      services.set(service[1], current)
      continue
    }
    if (!current) continue
    const merge = /^\s+<<:\s*(.+)$/.exec(line)
    if (merge?.[1]) {
      for (const [, name] of merge[1].matchAll(/\*([\w-]+)/g)) {
        for (const variable of anchors.get(name ?? '') ?? []) current.add(variable)
      }
      continue
    }
    const variable = VARIABLE.exec(line)
    if (variable?.[1]) current.add(variable[1])
  }
  return services
}
