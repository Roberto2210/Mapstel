import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'

class ErrorBoundary extends React.Component {
  constructor(props){ super(props); this.state = { hasError:false, error:null } }
  static getDerivedStateFromError(error){ return { hasError:true, error } }
  componentDidCatch(error, info){ console.error('App crashed:', error, info) }
  render(){
    if (this.state.hasError) {
      return React.createElement('div', {style:{padding:16,color:'#e74c3c',fontFamily:'ui-sans-serif'}},
        React.createElement('h2', null, 'Hubo un error al renderizar la app'),
        React.createElement('pre', {style:{whiteSpace:'pre-wrap'}}, String(this.state.error))
      )
    }
    return this.props.children
  }
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)
