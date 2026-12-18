import { mount } from 'svelte';
import Overview from './Overview.svelte';
const target = document.getElementById('app');
if (!target) throw new Error('Missing overview mount');
mount(Overview, { target });
