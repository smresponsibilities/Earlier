import { flushSync, mount } from 'svelte';
import '../../../../packages/ui/src/tokens.css';
import './popup.css';
import './site-monogram.css';
import Popup from './Popup.svelte';

const target = document.getElementById('app');
if (!target) throw new Error('Missing popup mount');

mount(Popup, { target });
flushSync();