'use client'

import { type ComponentProps, createContext, useActionState, useContext } from 'react'

import type { FormAction, FormState, Refusal, SubmittedValues } from '@/lib/form-state'

const Submitted = createContext<SubmittedValues | null>(null)

const useSubmitted = (name: string | undefined, initial: string): string =>
  useContext(Submitted)?.[name ?? '']?.[0] ?? initial

export const RefusableForm = ({
  refusal,
  isPending,
  ...form
}: ComponentProps<'form'> & { refusal: Refusal | null; isPending: boolean }) => (
  <Submitted value={refusal?.values ?? null}>
    <form
      {...form}
      aria-busy={isPending}
      onSubmit={(event) => {
        if (isPending) event.preventDefault()
      }}
    />
    {refusal ? (
      <p className="form-error" role="alert">
        {refusal.error}
      </p>
    ) : null}
  </Submitted>
)

export const ActionForm = ({
  action,
  ...form
}: Omit<ComponentProps<'form'>, 'action'> & { action: FormAction<FormState> }) => {
  const [refusal, submit, isPending] = useActionState(action, null)
  return <RefusableForm {...form} action={submit} refusal={refusal} isPending={isPending} />
}

export const FormInput = ({ defaultValue, ...input }: ComponentProps<'input'>) => (
  <input {...input} defaultValue={useSubmitted(input.name, String(defaultValue ?? ''))} />
)

export const FormSelect = ({ defaultValue, ...select }: ComponentProps<'select'>) => {
  const selected = useSubmitted(select.name, String(defaultValue ?? ''))
  return <select {...select} key={selected} defaultValue={selected} />
}

export const FormCheckbox = ({
  defaultChecked,
  ...input
}: Omit<ComponentProps<'input'>, 'type'>) => {
  const submitted = useContext(Submitted)
  const checked = submitted
    ? (submitted[input.name ?? ''] ?? []).includes(String(input.value ?? 'on'))
    : defaultChecked
  return <input {...input} type="checkbox" defaultChecked={checked ?? false} />
}
