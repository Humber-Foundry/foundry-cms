/**
 * Recognises an error class across module copies (ADR-0067).
 *
 * In development, Next builds the page graph and the route-handler graph as
 * separate module copies. Each copy has its own error classes. The development
 * stores on `globalThis` throw the classes of the copy that made them, so an
 * `instanceof` check in another copy is false (#409).
 *
 * `brandErrorClass` puts a `Symbol.for` key on the class prototype. Every
 * module copy makes the same symbol from the same stable name, so the guard it
 * returns is true for an error of that class from any copy. A subclass
 * inherits the key through its prototype, the same way `instanceof` matches a
 * subclass.
 *
 * The stable name is a literal string, not `Class.name`, because a minified
 * build can rename a class. Each stable name is used by one class only.
 *
 * The brand identifies the class across module copies. It is not an
 * authenticity check: an object that copies the symbol key passes the guard.
 */
export function brandErrorClass<T extends Error>(
  // Any constructor arguments: the guard only reads the prototype.
  errorClass: abstract new (...args: any[]) => T,
  stableName: string,
): (value: unknown) => value is T {
  const brand = Symbol.for(`@humber-foundry/application/error/${stableName}`);
  Object.defineProperty(errorClass.prototype, brand, { value: true });
  return (value: unknown): value is T =>
    typeof value === "object" &&
    value !== null &&
    (value as Record<symbol, unknown>)[brand] === true;
}
