import { createApp } from 'vue'
import App from './App.vue'
import './styles/hud.css'
import { installWallpaperBridge } from './state/wallpaper'

// 在挂载前挂好监听：Wallpaper Engine 会在页面加载后立刻推送一轮用户属性
installWallpaperBridge()

createApp(App).mount('#app')
