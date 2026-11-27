'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')

const miniRoot = path.resolve(__dirname, '../miniprogram')
const app = JSON.parse(fs.readFileSync(path.join(miniRoot, 'app.json'), 'utf8'))

for (const pagePath of app.pages) {
  test(`${pagePath} 的页面文件和模板事件绑定完整`, () => {
    const filename = path.join(miniRoot, `${pagePath}.js`)
    let definition
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      require: createRequire(filename),
      Page: page => { definition = page }
    }, { filename })
    assert.ok(definition)
    JSON.parse(fs.readFileSync(path.join(miniRoot, `${pagePath}.json`), 'utf8'))
    assert.ok(fs.existsSync(path.join(miniRoot, `${pagePath}.ttss`)))
    const markup = fs.readFileSync(path.join(miniRoot, `${pagePath}.ttml`), 'utf8')
    const bindings = [...markup.matchAll(/\b(?:capture-)?(?:bind|catch):?[\w-]+="([^"]+)"/g)]
    assert.ok(bindings.length > 0)
    for (const [, handler] of bindings) {
      assert.equal(typeof definition[handler], 'function', `缺少事件处理方法: ${handler}`)
    }
  })
}
