// Panel entry. The DOM is built with createElement and textContent only (docs/design.md 12.3).
import { t } from '../shared/i18n/index.ts'

const title = document.createElement('h1')
title.textContent = t('panel.title')

const note = document.createElement('p')
note.textContent = t('panel.notReady', { name: t('panel.title') })

document.body.append(title, note)
