// ADE 插件 client：注册设置页（宿主提供路由 #/plugin/ade/settings）与侧栏条目。
import type { PluginUiDefinition } from 'nx-kv/plugin-sdk/client';
import SettingsPage from './SettingsPage.js';
import './style.css';

const definition: PluginUiDefinition = {
  api: '^1',
  icon: 'task',
  components: { settings: SettingsPage },
  pages: {
    settings: { title: 'ADE 领取' },
  },
  sidebar: [{ id: 'ade-claim', label: 'ADE 领取', icon: 'task', page: 'settings', order: 40 }],
};

if (window.NxkvPluginHost) {
  window.NxkvPluginHost.registerPlugin('ade', definition);
} else {
  console.warn('[ade] NxkvPluginHost 未注入，插件 UI 未注册');
}
