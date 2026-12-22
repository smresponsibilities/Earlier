import { mount } from 'svelte';
import Privacy from './Privacy.svelte';

const target = document.getElementById('app');
if (!target) throw new Error('Missing privacy mount');
mount(Privacy, { target });