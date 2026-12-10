/** A promise the test settles by hand — the server taking its time, a question not yet answered. */
export function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/** A body that arrives in two chunks with the second held back until `held` settles, as a big download does. */
export function slowBody(first: string, second: string, held: Promise<void>) {
  const enc = new TextEncoder()
  let step = 0
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      if (step === 0) c.enqueue(enc.encode(first))
      else if (step === 1) { await held; c.enqueue(enc.encode(second)) }
      else c.close()
      step += 1
    },
  })
}
