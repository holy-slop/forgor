import { registerRootComponent } from 'expo';

import App from './App';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that in Forgor Dev and in the released app
// the environment is set up appropriately
registerRootComponent(App);
