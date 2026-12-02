- dialog "添加插件":
  - heading "添加插件" [level=2]
  - button "关闭"
  - paragraph: 输入 SoleAPI 插件市场中插件的包名。
  - textbox "插件包名" [invalid]:
    - /placeholder: 例如 dsh-plugin-whale-pet
    - text: ./relative
  - alert: 请输入插件包名，可在后面加 @版本号：a local path must be absolute
  - button "插件安装引导和示例"
  - note: 请确认插件来源可信。插件在本机以你的权限运行，来源不明的插件可能损坏 SoleAPI Agent，或读取和泄露你的数据。 按需安装的官方插件会在版本与 DSH 不同时提供“更新”。其他插件请先卸载再安装新版。
  - button "安装"

{
  "packageName": [
    {
      "colorScheme": "light",
      "focused": {
        "outline": "none",
        "boxShadow": "rgb(0, 117, 255) 0px 0px 0px 0.5px inset",
        "borderColor": "rgb(220, 38, 38)"
      },
      "blurred": {
        "outline": "none",
        "boxShadow": "none",
        "borderColor": "rgb(220, 38, 38)"
      }
    },
    {
      "colorScheme": "dark",
      "focused": {
        "outline": "none",
        "boxShadow": "rgb(77, 155, 255) 0px 0px 0px 0.5px inset",
        "borderColor": "rgb(248, 113, 113)"
      },
      "blurred": {
        "outline": "none",
        "boxShadow": "none",
        "borderColor": "rgb(248, 113, 113)"
      }
    }
  ]
}
