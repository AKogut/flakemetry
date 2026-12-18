export type SubmittedValues = Record<string, string[]>

export interface Refusal {
  error: string
  values: SubmittedValues
}

export type FormState = Refusal | null

export type FormAction<State> = (previous: State, formData: FormData) => Promise<State>

const isFrameworkField = (name: string): boolean => name.startsWith('$ACTION')

export const refuse = (formData: FormData, error: string): Refusal => {
  const values: SubmittedValues = {}
  for (const [name, value] of formData.entries()) {
    if (typeof value !== 'string' || isFrameworkField(name)) continue
    values[name] = [...(values[name] ?? []), value]
  }
  return { error, values }
}
