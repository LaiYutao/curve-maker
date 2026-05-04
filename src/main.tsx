// React 是前端界面库，负责把组件渲染到浏览器页面。
import React from 'react';

// ReactDOM 提供 createRoot，用来把 React 应用挂载到 HTML 节点上。
import ReactDOM from 'react-dom/client';

// App 是本项目的主组件，包含画布、工具栏和属性面板。
import { App } from './App';

// 引入全局样式和 Tailwind CSS。
import './styles.css';

// 找到 index.html 里的 <div id="root"></div>，并把 App 渲染进去。
ReactDOM.createRoot(document.getElementById('root')!).render(
  // StrictMode 是 React 的开发检查模式，帮助发现不安全的组件写法。
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
