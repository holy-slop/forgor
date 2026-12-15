// Android is out of scope for v1: Metro resolves `./src/ui/Root` to this file on Android, which
// keeps running Spike 1's universal (@expo/ui) mock screen. See DECISIONS.md.
export { UniversalTaskListScreen as Root } from './universal/UniversalTaskListScreen';
