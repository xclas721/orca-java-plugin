// Offline checks of the public-API comparison (src/worker/apiDiff.ts).
// Run: npm test
import { apiChanges, apiSurface } from '../src/worker/apiDiff'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}
const surface = (src: string) => Object.fromEntries([...apiSurface(src)].map(([k, v]) => [k, [...v].sort()]))

const before = `package a;
import java.util.List;
/** Doc with { braces } and "quotes". */
public class Greeter {
  public static final String HELLO = "hi; {", OTHER = "x";
  private int count;
  int packagePrivate;
  protected List<String> names = new java.util.ArrayList<>();
  public Greeter(String name) { this.count = 0; }
  @Override
  public String toString() { return "Greeter{" + count + "}"; }
  public <T extends Comparable<T>> T max(final List<T> items, java.util.Map<String, Integer> map) throws java.io.IOException { if (true) { return null; } return null; }
  private void hidden() {}
  public interface Listener { void heard(String what); default void reset() {} }
  public enum Mood { HAPPY, SAD("s") { }, ; Mood() {} Mood(String s) {} public int level() { return 0; } }
  static class Inner { public void notApi() {} }
  public record Point(int x, int y) { public int sum() { return x + y; } }
}
class Helper { public void notApiEither() {} }
`
eq(surface(before), {
  Greeter: ['protected List<String> names', 'public <T extends Comparable<T>> T max(List<T>, java.util.Map<String, Integer>) throws java.io.IOException', 'public Greeter(String)', 'public String toString()', 'public static final String HELLO', 'public static final String OTHER'],
  'Greeter.Listener': ['void heard(String)', 'void reset()'],
  'Greeter.Mood': ['constant HAPPY', 'constant SAD', 'public int level()'],
  'Greeter.Point': ['public int sum()', 'public int x()', 'public int y()'],
}, 'surface: public / protected members, interface members, enum constants; private, package-private and non-public types left out')

const after = before
  .replace('public Greeter(String name)', 'public Greeter(String fullName)') // parameter rename: same API
  .replace('private void hidden() {}', 'private void hidden(int x) {}') // private: not API
  .replace('public String toString()', '@Deprecated public String toString()') // annotation: not compared
  .replace('void heard(String what);', 'void heard(String what, int times);')
  .replace('HAPPY, SAD', 'HAPPY, ANGRY, SAD')
  .replace('  static class Inner', '  public void greet() {}\n  static class Inner')
eq(apiChanges(before, after), [
  { type: 'Greeter.Listener', kind: 'removed', member: 'void heard(String)' },
  { type: 'Greeter', kind: 'added', member: 'public void greet()' },
  { type: 'Greeter.Listener', kind: 'added', member: 'void heard(String, int)' },
  { type: 'Greeter.Mood', kind: 'added', member: 'constant ANGRY' },
], 'changes: a changed interface method, a new method, a new enum constant; renames and annotations ignored')
eq(apiChanges(null, 'public class N { public void x() {} }'), [{ type: 'N', kind: 'typeAdded' }], 'a new file: the type is added')
eq(apiChanges('public class N { public void x() {} }', null), [{ type: 'N', kind: 'typeRemoved' }], 'a deleted file: the type is removed')
eq(apiChanges(before, before), [], 'no change: nothing')
eq(apiChanges('public interface I { void a(); int X = 1; }', 'public interface I { public abstract void a(); public static final int X = 2; }'), [], 'interface: spelling out the implied public / abstract / static final is no change')
eq(apiChanges('public record R(int a) {}', 'public record R(@Deprecated int a, java.util.List<String> names) {}'), [{ type: 'R', kind: 'added', member: 'public java.util.List<String> names()' }], 'a record component added: a new accessor')

const tricky = `public class T {
  public static final int[] Q = {1, 2}, R = null;
  public static final java.util.function.Function<String, String> F = s -> s, G = null;
  public static final Runnable H = new Runnable() { public void run() { int x; } };
  @SuppressWarnings(value = "x") public void annotated() {}
  public record P(int a) { public P { } }
}`
eq([...apiSurface(tricky).get('T')!].sort(), ['public static final Runnable H', 'public static final int[] Q', 'public static final int[] R', 'public static final java.util.function.Function<String, String> F', 'public static final java.util.function.Function<String, String> G', 'public void annotated()'], 'fields after an array initializer or a lambda, an anonymous class, an annotation with an argument')
eq([...apiSurface(tricky).get('T.P')!], ['public int a()'], 'a compact constructor is not a field')

console.log(failures ? `${failures} failure(s)` : 'api diff ok')
process.exit(failures ? 1 : 0)
