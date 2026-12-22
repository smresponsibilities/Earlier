import { mount } from 'svelte';
import Verify from './Verify.svelte';

const target = document.getElementById('app');
if (!target) throw new Error('Missing verify mount');
mount(Verify, { target });